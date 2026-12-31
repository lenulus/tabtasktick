// Groups View Module
// Handles the tab groups management view

import { showNotification } from '../core/shared-utils.js';
import { getGroupColor } from '../core/utils.js';
import { t, tPlural } from '../../../services/utils/i18n.js';
import { formatNothingToGroup } from '../../../services/utils/activityFormatter.js';
import { escapeHtml, safeColor } from '../../../services/utils/html.js';
import { getFaviconUrl } from '../../../services/utils/favicon.js';
import { sendMessage } from '../../../services/utils/messages.js';
import { undo } from '../../../services/utils/undo.js';

// Store UI collapsed state for groups
const collapsedGroups = new Set();

export async function ungroupAllTabs() {
  try {
    // Get ALL tabs across all windows (consistent with loadGroupsView)
    const tabs = await chrome.tabs.query({});

    // Filter for only grouped tabs
    const groupedTabs = tabs.filter(tab => tab.groupId && tab.groupId !== -1);

    if (groupedTabs.length === 0) {
      showNotification(t('dashboard_groups_noGroupedTabs'), 'info');
      return;
    }

    // Route through background → engine (via ungroup action)
    const tabIds = groupedTabs.map(tab => tab.id);
    await sendMessage({
      action: 'ungroupTabs',
      tabIds: tabIds
    });

    showNotification(tPlural('dashboard_groups_ungroupedTabs', groupedTabs.length), 'success');
    await loadGroupsView(); // Refresh the view
  } catch (error) {
    console.error('Failed to ungroup tabs:', error);
    showNotification(t('dashboard_groups_ungroupFailed'), 'error');
  }
}

export async function loadGroupsView() {
  try {
    // Get ALL tabs and groups across all windows (like tabs view does)
    const tabs = await chrome.tabs.query({});
    const groups = await chrome.tabGroups.query({});

    const groupsMap = new Map();

    // Initialize groups
    groups.forEach(group => {
      groupsMap.set(group.id, {
        ...group,
        tabs: []
      });
    });

    // Add tabs to groups
    tabs.forEach(tab => {
      if (tab.groupId && tab.groupId !== -1) {
        if (groupsMap.has(tab.groupId)) {
          groupsMap.get(tab.groupId).tabs.push(tab);
        }
      }
    });

    renderGroups(Array.from(groupsMap.values()));
  } catch (error) {
    console.error('Failed to load groups:', error);
  }
}

export function renderGroups(groups) {
  const container = document.getElementById('groupsContainer');
  container.innerHTML = '';
  
  if (groups.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <h3>${t('dashboard_groups_emptyTitle')}</h3>
        <p>${t('dashboard_groups_emptyText')}</p>
        <button class="btn btn-primary" id="groupByDomainBtn">${t('dashboard_groups_groupByDomainBtn')}</button>
      </div>
    `;
    // Add event listener after creating the button
    document.getElementById('groupByDomainBtn')?.addEventListener('click', groupTabsByDomain);
    return;
  }
  
  groups.forEach(group => {
    const card = document.createElement('div');
    card.className = 'group-card';

    // Use our stored UI state instead of Chrome's collapsed state
    const isUICollapsed = collapsedGroups.has(group.id);

    card.innerHTML = `
      <div class="group-header">
        <div class="group-title">
          <span class="group-color" style="background: ${safeColor(getGroupColor(group.color), 'grey')}"></span>
          <h3>${escapeHtml(group.title || t('dashboard_groups_untitled'))}</h3>
          <span class="group-count">${tPlural('dashboard_groups_tabCount', group.tabs.length)}</span>
        </div>
        <div class="group-actions">
          <button class="group-action-btn" data-action="collapse" data-group-id="${escapeHtml(group.id)}"
            title="${t('dashboard_groups_showTabs')}" aria-label="${t('dashboard_groups_showTabs')}" aria-expanded="${!isUICollapsed}">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" style="transform: ${isUICollapsed ? 'rotate(-90deg)' : ''}">
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </button>
          <button class="group-action-btn" data-action="close" data-group-id="${escapeHtml(group.id)}"
            title="${t('dashboard_tabs_closeGroupTitle')}" aria-label="${t('dashboard_tabs_closeGroupTitle')}">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </div>
      </div>
      <div class="group-tabs ${isUICollapsed ? 'collapsed' : ''}">
        ${group.tabs.map(tab => `
          <div class="group-tab-card">
            <img src="${escapeHtml(getFaviconUrl(tab.url))}" class="group-tab-favicon">
            <div class="group-tab-title">${escapeHtml(tab.title)}</div>
          </div>
        `).join('')}
      </div>
    `;
    
    container.appendChild(card);
  });
  
  setupGroupActions(container);
}

let listenersAttached = false;

/** Attaches the listener once, as the container stays when the groups are loaded again */
function setupGroupActions(container) {
  if (listenersAttached) return;
  listenersAttached = true;

  container.addEventListener('click', (e) => {
    const button = e.target.closest('.group-action-btn');
    if (button?.dataset.action === 'close') {
      closeGroup(parseInt(button.dataset.groupId));
      return;
    }

    const header = e.target.closest('.group-header');
    if (header) toggleGroup(header.closest('.group-card'));
  });
}

/** Shows or hides the tabs of a group here. The group itself stays as it is in Chrome */
function toggleGroup(card) {
  const button = card.querySelector('[data-action="collapse"]');
  const groupId = parseInt(button.dataset.groupId);
  const isCollapsed = card.querySelector('.group-tabs').classList.toggle('collapsed');
  collapsedGroups[isCollapsed ? 'add' : 'delete'](groupId);

  button.setAttribute('aria-expanded', String(!isCollapsed));
  button.querySelector('svg').style.transform = isCollapsed ? 'rotate(-90deg)' : '';
}

async function closeGroup(groupId) {
  try {
    const tabs = await chrome.tabs.query({ groupId });
    const tabIds = tabs.map(tab => tab.id);

    // Route through background → engine
    await sendMessage({
      action: 'closeTabs',
      tabIds: tabIds
    });

    await loadGroupsView(); // Reload the view
  } catch (error) {
    console.error('Failed to close group:', error);
    showNotification(t('dashboard_groups_closeFailed'), 'error');
  }
}

export async function groupTabsByDomain() {
  try {
    // Get current window to use targeted scope (group only within this window)
    const currentWindow = await chrome.windows.getCurrent();

    // Send message to background to perform grouping via unified service
    const { summary, keptInGroups, undoId } = await sendMessage({
      action: 'groupByDomain',
      scope: 'targeted',
      windowId: currentWindow.id
    });

    await loadGroupsView();

    const groupsCreated = summary?.groupsCreated || 0;
    const groupsReused = summary?.groupsReused || 0;

    if (groupsCreated > 0 || groupsReused > 0) {
      const message = t('dashboard_groups_groupedResult', [String(groupsCreated), String(groupsReused)]);
      showNotification(message, 'success', {
        label: t('common_undo'),
        onClick: async () => {
          const undone = await undo([undoId]);
          showNotification(undone.message, undone.type);
          await loadGroupsView();
        }
      });
    } else {
      showNotification(formatNothingToGroup(t('dashboard_groups_noTabsToGroup'), keptInGroups), 'info');
    }
  } catch (error) {
    console.error('Failed to group tabs by domain:', error);
    showNotification(t('dashboard_groups_groupByDomainFailed'), 'error');
  }
}


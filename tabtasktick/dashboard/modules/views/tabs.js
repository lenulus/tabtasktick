// Tabs View Module
// Handles the main tabs list view with grid/tree display modes

import {
  getHostname,
  generateWindowColor,
  getGroupColor,
  getTabState,
  getLastAccessText
} from '../core/utils.js';

import state from '../core/state.js';

import {
  handleTabSelection,
  setTabsSelected,
  selectAllTabs,
  showSelection,
  showNotification,
  showRenameWindowsDialog,
  clearSelection
} from '../core/shared-utils.js';

import { openDialog, closeDialog } from '../core/dialog.js';
import keyboardShortcuts from '../keyboard-shortcuts.js';

import {
  getWindowNamesAndSignatures,
  setWindowNamesAndSignatures,
  getWindowSignature
} from '../../../services/utils/WindowNameService.js';

import { t, tPlural } from '../../../services/utils/i18n.js';
import { escapeHtml, safeColor } from '../../../services/utils/html.js';
import { getFaviconUrl } from '../../../services/utils/favicon.js';
import { sendMessage } from '../../../services/utils/messages.js';
import { findDuplicates } from '../../../services/selection/selectTabs.js';

// Track window filter selection to restore after rename dialog
let lastWindowFilterSelection = 'all';

// Cards and rows of the loaded tabs, by tab ID. Searching and sorting only change which are shown
const cards = new Map();
const rows = new Map();

// Windows and groups that are collapsed in the tree, as "window:<id>" and "group:<id>"
const collapsedSections = new Set();

let listenersAttached = false;

export async function loadTabsView(filter = undefined) {
  // Store current filter values before they are potentially cleared
  const searchInput = document.getElementById('searchTabs');
  const filterInput = document.getElementById('filterTabs');
  const windowInput = document.getElementById('windowFilter');
  const sortInput = document.getElementById('sortTabs');

  // Determine filter type:
  // - If filter is explicitly null (nav click), reset to 'all'
  // - If filter is a string like 'duplicates' (deep link), use that
  // - If filter is undefined (page refresh), preserve current dropdown value
  let filterType = 'all';
  if (filter === null) {
    filterType = 'all'; // Nav click - reset filters
  } else if (filter) {
    filterType = filter; // Deep link with specific filter
  } else if (filterInput) {
    filterType = filterInput.value; // Preserve current state
  }

  const preservedFilterState = {
    searchTerm: filter === null ? '' : (searchInput ? searchInput.value : ''),
    filterType: filterType,
    windowId: filter === null ? 'all' : (windowInput ? windowInput.value : 'all'),
    sortType: sortInput ? sortInput.value : 'default'
  };
  
  try {
    // Get tabs with time data from background script
    const { tabs, windows } = await sendMessage({ action: 'getTabs' });
    const groups = await chrome.tabGroups.query({});
    
    // Get custom window names from storage (keyed by window signature)
    const { windowNames, windowSignatures } = await getWindowNamesAndSignatures();
    
    // Create window color map with better color generation for many windows
    const windowColorMap = new Map();
    const windowNameMap = new Map();
    const windowSignatureMap = new Map();
    
    // Generate colors using HSL for even distribution
    
    // Sort windows by ID for consistent ordering
    const sortedWindows = windows.sort((a, b) => a.id - b.id);
    const currentWindowId = (await chrome.windows.getCurrent()).id;
    
    // Process each window
    sortedWindows.forEach((window, index) => {
      // Get tabs for this window
      const windowTabs = tabs.filter(t => t.windowId === window.id);
      const signature = getWindowSignature(windowTabs);
      windowSignatureMap.set(window.id, signature);
      
      // Assign color
      windowColorMap.set(window.id, generateWindowColor(index, windows.length));
      
      // Determine window name
      let windowName;
      
      // First check if we have a name for this window ID
      if (windowNames[window.id]) {
        windowName = windowNames[window.id];
      }
      // Then check if we recognize this window by its signature
      else if (signature && windowSignatures[signature]) {
        windowName = windowSignatures[signature];
        // Update the windowNames with current ID
        windowNames[window.id] = windowName;
      }
      // Otherwise generate smart default name based on content
      // Note: current window indicator is shown in dropdown as "(current, X tabs)"
      else {
        if (windowTabs.length > 0) {
          // Try to generate a smart name based on window content
          const domains = windowTabs.map(t => {
            try {
              return new URL(t.url).hostname.replace('www.', '');
            } catch {
              return '';
            }
          }).filter(d => d);
          
          // Find most common domain
          const domainCounts = {};
          domains.forEach(d => {
            domainCounts[d] = (domainCounts[d] || 0) + 1;
          });
          
          const topDomain = Object.entries(domainCounts)
            .sort((a, b) => b[1] - a[1])[0];
          
          if (topDomain && topDomain[1] >= 2) {
            // If one domain appears multiple times, use it as the name
            const domainBase = topDomain[0].split('.')[0];
            windowName = t('dashboard_tabs_smartWindowName',
              domainBase.charAt(0).toUpperCase() + domainBase.slice(1));
          } else {
            windowName = t('dashboard_tabs_defaultWindowName', String(index + 1));
          }
        } else {
          windowName = t('dashboard_tabs_defaultWindowName', String(index + 1));
        }
      }
      
      windowNameMap.set(window.id, windowName);
    });
    
    // Get last accessed time from session storage as fallback
    const lastAccessData = await chrome.storage.session.get('tabLastAccess').catch(() => ({}));
    const tabLastAccess = lastAccessData.tabLastAccess || {};

    // Update last access for active tabs
    tabs.forEach(tab => {
      if (tab.active) {
        tabLastAccess[tab.id] = Date.now();
      }
    });

    // Save updated access times
    await chrome.storage.session.set({ tabLastAccess }).catch(() => {});

    // Create group map
    const groupMap = new Map();
    groups.forEach(group => {
      groupMap.set(group.id, {
        title: group.title || t('dashboard_tabs_defaultGroupName', String(group.id)),
        color: group.color,
        collapsed: group.collapsed
      });
    });

    // Store window and group info globally
    window.windowInfo = { windowColorMap, windowNameMap, currentWindowId };
    window.groupInfo = groupMap;

    // Map tab data with real state information and window/group info
    // Priority: background timeData > session storage > Chrome API > null
    state.set('tabsData', tabs.map(tab => ({
      ...tab,
      url: tab.url || tab.pendingUrl || '', // A tab has no address of its own until its page answers
      lastAccessed: tab.timeData?.lastAccessed || tabLastAccess[tab.id] || tab.lastAccessed || null,
      windowColor: windowColorMap.get(tab.windowId),
      windowName: windowNameMap.get(tab.windowId),
      groupName: tab.groupId > 0 ? groupMap.get(tab.groupId)?.title : null,
      groupColor: tab.groupId > 0 ? groupMap.get(tab.groupId)?.color : null
    })));
    
    cards.clear();
    rows.clear();

    // Tabs that have been closed cannot stay selected
    const openTabIds = new Set(tabs.map(tab => tab.id));
    state.set('selectedTabs', new Set([...state.get('selectedTabs')].filter(id => openTabIds.has(id))));

    // Populate window filter dropdown - AFTER tabsData is populated so counts work
    updateWindowFilterDropdown(sortedWindows, windowNameMap, currentWindowId);
    
    // Restore filter values after UI elements (like windowFilter) are repopulated
    if (searchInput) searchInput.value = preservedFilterState.searchTerm;
    if (filterInput) filterInput.value = preservedFilterState.filterType;
    if (windowInput) {
      // Check if the preserved window ID still exists
      const windowExists = preservedFilterState.windowId === 'all' || 
                          windows.some(w => w.id === parseInt(preservedFilterState.windowId));
      windowInput.value = windowExists ? preservedFilterState.windowId : 'all';
    }
    if (sortInput) sortInput.value = preservedFilterState.sortType;
    
    // Save updated window mappings via service
    const updatedSignatures = Object.fromEntries(
      Array.from(windowSignatureMap.entries()).map(([id, sig]) => {
        const name = windowNameMap.get(id);
        return [sig, name];
      }).filter(([sig, name]) => sig && !name.startsWith('Window '))
    );
    await setWindowNamesAndSignatures(windowNames, updatedSignatures);
    
    filterTabs();
  } catch (error) {
    console.error('Failed to load tabs:', error);
  }
}

function updateTabCount(displayedCount, totalCount) {
  const tabCountEl = document.getElementById('tabCount');
  if (tabCountEl) {
    if (displayedCount === totalCount) {
      tabCountEl.textContent = `(${totalCount})`;
    } else {
      tabCountEl.textContent = t('dashboard_tabs_countOfTotal', [String(displayedCount), String(totalCount)]);
    }
  }
}

/** Switches between grid and tree, and remembers the choice */
export function setTabsViewMode(mode) {
  localStorage.setItem('tabsViewMode', mode);
  filterTabs();
}

function isTreeMode() {
  return localStorage.getItem('tabsViewMode') === 'tree';
}

function renderTabs(tabs) {
  attachListeners();

  const isTree = isTreeMode();
  document.querySelectorAll('#tabs .view-toggle-btn').forEach(btn => {
    btn.classList.toggle('active', (btn.dataset.view === 'tree') === isTree);
  });

  const grid = document.getElementById('tabsGrid');
  const tree = document.getElementById('tabsTree');
  const [shown, notShown] = isTree ? [tree, grid] : [grid, tree];
  notShown.replaceChildren();
  notShown.hidden = true;
  shown.hidden = false;

  updateTabCount(tabs.length, state.get('tabsData').length);

  if (tabs.length === 0) {
    shown.innerHTML = `
      <div class="empty-state">
        <h3>${t('dashboard_tabs_noTabsTitle')}</h3>
        <p>${t('dashboard_tabs_noTabsText')}</p>
      </div>
    `;
  } else if (isTree) {
    tree.replaceChildren(...groupTabsByWindow(tabs).map(createTreeWindow));
  } else {
    grid.replaceChildren(...tabs.map(tab => getOrCreate(cards, tab, createTabCard)));
  }

  showSelection();
  keyboardShortcuts.setFocusableItems(shown.querySelectorAll('.tab-card, [role="treeitem"]'));
}

/** Listeners on the containers, which stay when their content is replaced */
function attachListeners() {
  if (listenersAttached) return;
  listenersAttached = true;

  const tree = document.getElementById('tabsTree');
  tree.addEventListener('click', handleTreeClick);
  tree.addEventListener('change', handleSectionSelection);
}

function getOrCreate(elements, tab, create) {
  if (!elements.has(tab.id)) elements.set(tab.id, create(tab));
  return elements.get(tab.id);
}

function goToTab(tab) {
  chrome.tabs.update(tab.id, { active: true });
  chrome.windows.update(tab.windowId, { focused: true });
}

function createTabCard(tab) {
  const card = document.createElement('div');
  card.className = 'tab-card';
  card.dataset.tabId = tab.id;
  card.setAttribute('role', 'group');
  card.setAttribute('aria-label', tab.title);

  // Add window color as border
  if (tab.windowColor) {
    card.style.borderLeft = `4px solid ${tab.windowColor}`;
  }

  const badges = [];
  if (tab.pinned) badges.push(`<span class="tab-badge pinned">${t('dashboard_tabs_badgePinned')}</span>`);
  if (tab.audible) badges.push(`<span class="tab-badge audible">${t('dashboard_tabs_badgePlaying')}</span>`);
  if (tab.category && tab.category !== 'unknown') badges.push(`<span class="tab-badge category">${escapeHtml(tab.category)}</span>`);

  card.innerHTML = `
    <div class="window-indicator" style="background: ${safeColor(tab.windowColor, '#999')};" title="${escapeHtml(tab.windowName || t('dashboard_tabs_unknownWindow'))}"></div>
    <label class="tab-select-wrapper">
      <input type="checkbox" class="tab-checkbox" tabindex="-1" aria-label="${t('dashboard_tabs_selectTab')}" data-tab-id="${escapeHtml(tab.id)}">
      <span class="tab-select-indicator"></span>
    </label>
    <div class="tab-header">
      <img src="${escapeHtml(getFaviconUrl(tab.url))}" class="tab-favicon" alt="">
      <div class="tab-title" title="${escapeHtml(tab.title)}">${escapeHtml(tab.title)}</div>
    </div>
    <div class="tab-url" title="${escapeHtml(tab.url)}">${escapeHtml(getHostname(tab.url))}</div>
    ${badges.length > 0 ? `<div class="tab-badges">${badges.join('')}</div>` : ''}
    <div class="tab-hover-info">
      <span class="tab-state">${escapeHtml(getTabState(tab))}</span>
      <span class="tab-access">${escapeHtml(t('dashboard_tabs_lastAccessed', getLastAccessText(tab)))}</span>
    </div>
  `;

  // Only click events tell whether the Shift key is held, and the keyboard causes them as well
  card.querySelector('.tab-checkbox').addEventListener('click', (e) => {
    handleTabSelection(tab.id, e.target.checked, e.shiftKey);
  });

  card.addEventListener('click', (e) => {
    if (!e.target.closest('.tab-select-wrapper')) goToTab(tab);
  });

  // Add double-click handler to show details
  card.addEventListener('dblclick', (e) => {
    if (e.target.closest('.tab-select-wrapper')) return;
    e.preventDefault();
    showTabDetails(tab);
  });

  return card;
}

/** Groups tabs by window, and in each window by tab group */
function groupTabsByWindow(tabs) {
  const windows = new Map();

  tabs.forEach(tab => {
    if (!windows.has(tab.windowId)) {
      windows.set(tab.windowId, {
        id: tab.windowId,
        name: tab.windowName || t('dashboard_tabs_defaultWindowName', String(tab.windowId)),
        color: tab.windowColor || '#999',
        tabCount: 0,
        groups: new Map(),
        ungroupedTabs: []
      });
    }

    const window = windows.get(tab.windowId);
    window.tabCount++;

    if (tab.groupId && tab.groupId !== -1) {
      if (!window.groups.has(tab.groupId)) {
        window.groups.set(tab.groupId, {
          id: tab.groupId,
          windowId: tab.windowId,
          name: tab.groupName || t('dashboard_tabs_defaultGroupName', String(tab.groupId)),
          color: getGroupColor(tab.groupColor),
          tabs: []
        });
      }
      window.groups.get(tab.groupId).tabs.push(tab);
    } else {
      window.ungroupedTabs.push(tab);
    }
  });

  return [...windows.values()];
}

function createTreeWindow(window) {
  const windowEl = document.createElement('div');
  windowEl.className = 'tree-window';
  windowEl.dataset.windowId = window.id;

  const header = createSectionHeader('window', window.id, window.name, 1);
  header.classList.add('tree-window-header');
  header.dataset.windowId = window.id;
  header.innerHTML = `
    <svg class="tree-expand-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor">
      <polyline points="6 9 12 15 18 9"></polyline>
    </svg>
    <input type="checkbox" class="tree-select-checkbox" tabindex="-1" title="${t('dashboard_tabs_selectAllInWindow')}">
    <div class="tree-window-color" style="background: ${safeColor(window.color, '#999')};"></div>
    <div class="tree-window-name">${escapeHtml(window.name)}</div>
    <div class="tree-window-count">${escapeHtml(tPlural('dashboard_tabs_windowTabCount', window.tabCount))}</div>
    <div class="tree-window-actions">
      <button class="tree-action-btn" title="${t('dashboard_tabs_closeWindowTitle')}" data-action="close-window">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <line x1="18" y1="6" x2="6" y2="18"></line>
          <line x1="6" y1="6" x2="18" y2="18"></line>
        </svg>
      </button>
    </div>
  `;
  header.addEventListener('dragover', handleDragOver);
  header.addEventListener('drop', handleDropOnWindow);

  const content = document.createElement('div');
  content.className = 'tree-window-content';
  window.groups.forEach(group => content.appendChild(createTreeGroup(group)));

  if (window.ungroupedTabs.length > 0) {
    const ungroupedEl = document.createElement('div');
    ungroupedEl.className = 'tree-ungrouped';

    const ungroupedHeader = document.createElement('div');
    ungroupedHeader.className = 'tree-ungrouped-header';
    ungroupedHeader.textContent = t('dashboard_tabs_ungroupedTabs');
    ungroupedEl.append(ungroupedHeader, ...window.ungroupedTabs.map(tab => getOrCreate(rows, tab, createTreeTab)));
    content.appendChild(ungroupedEl);
  }

  windowEl.append(header, content);
  return windowEl;
}

function createTreeGroup(group) {
  const groupEl = document.createElement('div');
  groupEl.className = 'tree-group';
  groupEl.dataset.groupId = group.id;

  const header = createSectionHeader('group', group.id, group.name, 2);
  header.classList.add('tree-group-header');
  header.dataset.groupId = group.id;
  header.dataset.windowId = group.windowId;
  header.innerHTML = `
    <svg class="tree-expand-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" style="width: 14px; height: 14px;">
      <polyline points="6 9 12 15 18 9"></polyline>
    </svg>
    <input type="checkbox" class="tree-select-checkbox" tabindex="-1" title="${t('dashboard_tabs_selectAllInGroup')}">
    <div class="tree-group-color" style="background: ${safeColor(group.color, '#999')};"></div>
    <div class="tree-group-name">${escapeHtml(group.name)}</div>
    <div class="tree-window-count">${escapeHtml(tPlural('dashboard_tabs_windowTabCount', group.tabs.length))}</div>
    <div class="tree-group-actions">
      <button class="tree-action-btn" title="${t('dashboard_tabs_renameGroupTitle')}" data-action="rename-group">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
          <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
        </svg>
      </button>
      <button class="tree-action-btn" title="${t('dashboard_tabs_closeGroupTitle')}" data-action="close-group">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <line x1="18" y1="6" x2="6" y2="18"></line>
          <line x1="6" y1="6" x2="18" y2="18"></line>
        </svg>
      </button>
    </div>
  `;
  header.addEventListener('dragover', handleDragOver);
  header.addEventListener('drop', handleDropOnGroup);

  const content = document.createElement('div');
  content.className = 'tree-group-content';
  content.append(...group.tabs.map(tab => getOrCreate(rows, tab, createTreeTab)));

  groupEl.append(header, content);
  return groupEl;
}

/** The row of a window or group, which collapses what is below it */
function createSectionHeader(type, id, name, level) {
  const header = document.createElement('div');
  header.dataset.section = `${type}:${id}`;
  header.setAttribute('role', 'treeitem');
  header.setAttribute('aria-level', level);
  header.setAttribute('aria-label', name);
  setCollapsed(header, collapsedSections.has(header.dataset.section));
  return header;
}

function setCollapsed(header, isCollapsed) {
  header.classList.toggle('collapsed', isCollapsed);
  header.setAttribute('aria-expanded', !isCollapsed);
  if (isCollapsed) {
    collapsedSections.add(header.dataset.section);
  } else {
    collapsedSections.delete(header.dataset.section);
  }
}

async function handleTreeClick(e) {
  const header = e.target.closest('[data-section]');
  if (!header) return; // A tab, which has its own listeners

  switch (e.target.closest('.tree-action-btn')?.dataset.action) {
  case 'close-window':
    if (confirm(t('dashboard_tabs_confirmCloseWindow'))) {
      await changeTabs(() => sendMessage({ action: 'closeWindow', windowId: parseInt(header.dataset.windowId) }),
        'dashboard_notify_closeTabsFailed');
    }
    break;
  case 'close-group':
    if (confirm(t('dashboard_tabs_confirmCloseGroup'))) {
      const groupId = parseInt(header.dataset.groupId);
      const tabIds = state.get('tabsData').filter(tab => tab.groupId === groupId).map(tab => tab.id);
      await changeTabs(() => sendMessage({ action: 'closeTabs', tabIds }), 'dashboard_notify_closeTabsFailed');
    }
    break;
  case 'rename-group':
    renameGroup(header);
    break;
  default:
    // Checkboxes select, and a name can be selected as text or edited
    if (!e.target.matches('input, .tree-group-name')) {
      setCollapsed(header, !header.classList.contains('collapsed'));
    }
  }
}

/** Selects or deselects all tabs of a window or group that are shown */
function handleSectionSelection(e) {
  if (!e.target.matches('.tree-select-checkbox')) return;

  const section = e.target.closest('.tree-group, .tree-window');
  const tabIds = [...section.querySelectorAll('.tree-tab')].map(row => parseInt(row.dataset.tabId));
  setTabsSelected(tabIds, e.target.checked);
}

/** Changes something in the browser, reports a failure, and shows the tabs as they are then */
async function changeTabs(change, failureKey) {
  try {
    await change();
  } catch (error) {
    console.error('Failed to change tabs:', error);
    showNotification(t(failureKey, error.message), 'error');
  }
  await loadTabsView();
}

/** Lets the user edit the name of a group in place. Enter saves, and Escape or an empty name keeps the old one */
function renameGroup(header) {
  const nameEl = header.querySelector('.tree-group-name');
  const oldName = nameEl.textContent;

  nameEl.contentEditable = 'plaintext-only';
  nameEl.focus();
  window.getSelection().selectAllChildren(nameEl);

  const onKeyDown = (e) => {
    e.stopPropagation(); // Escape would clear the search as well
    if (e.key === 'Escape') nameEl.textContent = oldName;
    if (e.key === 'Enter' || e.key === 'Escape') {
      e.preventDefault();
      nameEl.blur();
    }
  };
  nameEl.addEventListener('keydown', onKeyDown);
  nameEl.addEventListener('blur', async () => {
    nameEl.removeEventListener('keydown', onKeyDown);
    nameEl.contentEditable = 'false';

    const title = nameEl.textContent.trim();
    if (title && title !== oldName) {
      await changeTabs(() => chrome.tabGroups.update(parseInt(header.dataset.groupId), { title }),
        'dashboard_tabs_renameGroupFailed');
    } else {
      nameEl.textContent = oldName;
    }
  }, { once: true });
}

// Drag and drop handlers
function handleDragOver(e) {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  
  // Add visual feedback
  this.classList.add('drop-target');
  
  // Clear other drop targets
  document.querySelectorAll('.drop-target').forEach(el => {
    if (el !== this) el.classList.remove('drop-target');
  });
}

async function handleDropOnWindow(e) {
  e.preventDefault();
  e.stopPropagation();
  
  this.classList.remove('drop-target');
  
  const data = JSON.parse(e.dataTransfer.getData('application/json'));
  const targetWindowId = parseInt(this.dataset.windowId);
  
  if (data.sourceWindowId === targetWindowId) {
    // Same window, just remove from group if in one
    if (data.sourceGroupId && data.sourceGroupId !== -1) {
      try {
        await chrome.tabs.ungroup(data.tabIds);
        showNotification(tPlural('dashboard_tabs_removedFromGroup', data.tabIds.length), 'success');
        await loadTabsView();
      } catch (error) {
        console.error('Failed to ungroup tabs:', error);
        showNotification(t('dashboard_tabs_ungroupFailed'), 'error');
      }
    }
  } else {
    // Different window, move tabs
    try {
      await chrome.tabs.move(data.tabIds, {
        windowId: targetWindowId,
        index: -1
      });
      showNotification(tPlural('dashboard_tabs_movedToWindow', data.tabIds.length), 'success');
      clearSelection();
      await loadTabsView();
    } catch (error) {
      console.error('Failed to move tabs:', error);
      showNotification(t('dashboard_notify_moveTabsFailed'), 'error');
    }
  }
}

async function handleDropOnGroup(e) {
  e.preventDefault();
  e.stopPropagation();
  
  this.classList.remove('drop-target');
  
  const data = JSON.parse(e.dataTransfer.getData('application/json'));
  const targetGroupId = parseInt(this.dataset.groupId);
  const targetWindowId = parseInt(this.dataset.windowId);
  
  try {
    // First move to target window if different
    if (data.sourceWindowId !== targetWindowId) {
      await chrome.tabs.move(data.tabIds, {
        windowId: targetWindowId,
        index: -1
      });
    }
    
    // Then add to group
    await chrome.tabs.group({
      tabIds: data.tabIds,
      groupId: targetGroupId
    });
    
    showNotification(tPlural('dashboard_tabs_addedToGroup', data.tabIds.length), 'success');
    clearSelection();
    await loadTabsView();
  } catch (error) {
    console.error('Failed to move tabs to group:', error);
    showNotification(t('dashboard_tabs_moveToGroupFailed'), 'error');
  }
}

function createTreeTab(tab) {
  const tabEl = document.createElement('div');
  tabEl.className = 'tree-tab';
  tabEl.draggable = true;
  tabEl.dataset.tabId = tab.id;
  tabEl.dataset.windowId = tab.windowId;
  tabEl.dataset.groupId = tab.groupId || -1;
  
  tabEl.setAttribute('role', 'treeitem');
  tabEl.setAttribute('aria-level', tab.groupId > 0 ? 3 : 2);
  tabEl.setAttribute('aria-label', tab.title);

  const badges = [];
  if (tab.pinned) badges.push(`<span class="tree-tab-badge pinned">${t('dashboard_tabs_treeBadgePin')}</span>`);
  if (tab.audible) badges.push(`<span class="tree-tab-badge audible">${t('dashboard_tabs_treeBadgeAudio')}</span>`);
  
  tabEl.innerHTML = `
    <input type="checkbox" class="tree-tab-checkbox tab-checkbox" tabindex="-1" data-tab-id="${escapeHtml(tab.id)}">
    <img src="${escapeHtml(getFaviconUrl(tab.url))}" class="tree-tab-favicon" alt="">
    <div class="tree-tab-title" title="${escapeHtml(tab.title)}">${escapeHtml(tab.title)}</div>
    <button class="tree-tab-details" title="${t('dashboard_tabs_detailsBtnTitle')}">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <circle cx="12" cy="12" r="10"></circle>
        <line x1="12" y1="16" x2="12" y2="12"></line>
        <line x1="12" y1="8" x2="12.01" y2="8"></line>
      </svg>
    </button>
    <button class="tree-tab-goto" title="${t('dashboard_tabs_gotoTabTitle')}">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
        <polyline points="15 3 21 3 21 9"></polyline>
        <line x1="10" y1="14" x2="21" y2="3"></line>
      </svg>
    </button>
    ${badges.length > 0 ? `<div class="tree-tab-badges">${badges.join('')}</div>` : ''}
  `;
  
  // A click anywhere in the row selects the tab, except on the buttons
  const checkbox = tabEl.querySelector('.tab-checkbox');
  tabEl.addEventListener('click', (e) => {
    if (e.target.closest('.tree-tab-details, .tree-tab-goto')) return;
    handleTabSelection(tab.id, e.target === checkbox ? checkbox.checked : !checkbox.checked, e.shiftKey);
  });

  // Add click handler to details button
  const detailsBtn = tabEl.querySelector('.tree-tab-details');
  if (detailsBtn) {
    detailsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      showTabDetails(tab);
    });
  }

  // Add click handler to goto button
  const gotoBtn = tabEl.querySelector('.tree-tab-goto');
  if (gotoBtn) {
    gotoBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      goToTab(tab);
    });
  }
  
  // Add drag and drop handlers
  tabEl.addEventListener('dragstart', (e) => {
    // If multiple tabs selected, drag them all
    const selectedTabs = state.get('selectedTabs');
    const tabsToMove = selectedTabs.has(tab.id) ? [...selectedTabs] : [tab.id];
    
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('application/json', JSON.stringify({
      tabIds: tabsToMove,
      sourceWindowId: tab.windowId,
      sourceGroupId: tab.groupId
    }));
    
    tabEl.classList.add('dragging');
  });
  
  tabEl.addEventListener('dragend', (e) => {
    tabEl.classList.remove('dragging');
    // Remove all drop zone indicators
    document.querySelectorAll('.drop-target, .drop-before, .drop-after').forEach(el => {
      el.classList.remove('drop-target', 'drop-before', 'drop-after');
    });
  });
  
  return tabEl;
}

function updateWindowFilterDropdown(windows, windowNameMap, currentWindowId) {
  const windowFilter = document.getElementById('windowFilter');
  if (!windowFilter) return;
  
  // Clear existing options except 'All Windows'
  windowFilter.innerHTML = `<option value="all">${t('dashboard_tabs_windowAll')}</option>`;

  // Add window options with custom names
  windows.forEach(window => {
    const option = document.createElement('option');
    option.value = window.id;
    const name = windowNameMap.get(window.id);
    const tabCount = state.get('tabsData').filter(tab => tab.windowId === window.id).length;
    const isCurrent = window.id === currentWindowId;
    option.textContent = isCurrent
      ? tPlural('dashboard_tabs_windowOptionCurrent', tabCount, name)
      : tPlural('dashboard_tabs_windowOption', tabCount, name);
    windowFilter.appendChild(option);
  });

  // Add rename option at the end
  const renameOption = document.createElement('option');
  renameOption.value = 'rename';
  renameOption.textContent = t('dashboard_tabs_renameWindowsOption');
  renameOption.style.borderTop = '1px solid #ddd';
  windowFilter.appendChild(renameOption);
}

export function filterTabs() {
  const searchTerm = document.getElementById('searchTabs').value.toLowerCase();
  const filterType = document.getElementById('filterTabs').value;
  const windowFilterValue = document.getElementById('windowFilter')?.value || 'all';
  const sortType = document.getElementById('sortTabs')?.value || 'default';

  // Handle rename option
  if (windowFilterValue === 'rename') {
    showRenameWindowsDialog();
    // Restore previous selection while dialog is open
    document.getElementById('windowFilter').value = lastWindowFilterSelection;
    return;
  }

  // Track current selection for restoration after rename
  lastWindowFilterSelection = windowFilterValue;
  
  let filtered = state.get('tabsData');
  
  // Apply search filter
  if (searchTerm) {
    filtered = filtered.filter(tab => 
      tab.title.toLowerCase().includes(searchTerm) ||
      tab.url.toLowerCase().includes(searchTerm)
    );
  }
  
  // Apply window filter
  if (windowFilterValue !== 'all') {
    const windowId = parseInt(windowFilterValue);
    filtered = filtered.filter(tab => tab.windowId === windowId);
  }
  
  // Apply type filter
  switch(filterType) {
  case 'active':
    filtered = filtered.filter(tab => tab.active);
    break;
  case 'suspended':
    filtered = filtered.filter(tab => tab.discarded);
    break;
  case 'pinned':
    filtered = filtered.filter(tab => tab.pinned);
    break;
  case 'audible':
    filtered = filtered.filter(tab => tab.audible);
    break;
  case 'muted':
    filtered = filtered.filter(tab => tab.mutedInfo && tab.mutedInfo.muted);
    break;
  case 'grouped':
    filtered = filtered.filter(tab => tab.groupId && tab.groupId !== -1);
    break;
  case 'ungrouped':
    filtered = filtered.filter(tab => !tab.groupId || tab.groupId === -1);
    break;
  case 'duplicates':
    filtered = [...findDuplicates(filtered).values()].flat();
    break;
  }
  
  sortAndRenderTabs(filtered, sortType);
}

function sortAndRenderTabs(tabs, sortType) {
  const sorted = [...tabs]; // Create a copy to avoid mutating original
  
  switch(sortType) {
  case 'window':
    // Group tabs by window
    sorted.sort((a, b) => {
      if (a.windowId !== b.windowId) {
        return a.windowId - b.windowId;
      }
      // Within same window, sort by index
      return a.index - b.index;
    });
    break;
      
  case 'recent':
    // Most recently used (active tabs first, then by last accessed)
    sorted.sort((a, b) => {
      if (a.active) return -1;
      if (b.active) return 1;
      return (b.lastAccessed || 0) - (a.lastAccessed || 0);
    });
    break;
      
  case 'oldest':
    // Least recently used
    sorted.sort((a, b) => {
      if (a.active) return 1;
      if (b.active) return -1;
      return (a.lastAccessed || 0) - (b.lastAccessed || 0);
    });
    break;
      
  case 'suspended':
    // Suspended tabs first (good for cleanup)
    sorted.sort((a, b) => {
      if (a.discarded && !b.discarded) return -1;
      if (!a.discarded && b.discarded) return 1;
      return 0;
    });
    break;
      
  case 'active':
    // Active/playing tabs first
    sorted.sort((a, b) => {
      const aScore = (a.active ? 4 : 0) + (a.audible ? 2 : 0) + (a.pinned ? 1 : 0);
      const bScore = (b.active ? 4 : 0) + (b.audible ? 2 : 0) + (b.pinned ? 1 : 0);
      return bScore - aScore;
    });
    break;
      
  case 'title':
    sorted.sort((a, b) => a.title.localeCompare(b.title));
    break;
      
  case 'domain':
    sorted.sort((a, b) => getHostname(a.url).localeCompare(getHostname(b.url)));
    break;

  case 'category':
    // Sort by category alphabetically, with 'unknown' at the end
    sorted.sort((a, b) => {
      const catA = a.category || 'unknown';
      const catB = b.category || 'unknown';

      // Put 'unknown' categories at the end
      if (catA === 'unknown' && catB !== 'unknown') return 1;
      if (catA !== 'unknown' && catB === 'unknown') return -1;

      // Alphabetical sort
      return catA.localeCompare(catB);
    });
    break;

  case 'default':
  default:
    // Keep original order (by tab index)
    break;
  }

  renderTabs(sorted);
}

// Show tab details modal for debugging
function showTabDetails(tab) {
  // Create modal
  const modal = document.createElement('div');
  modal.className = 'modal';

  // Format tab data for display
  const formatValue = (value) => {
    if (value === null) return '<span style="color: #999;">null</span>';
    if (value === undefined) return '<span style="color: #999;">undefined</span>';
    if (typeof value === 'boolean') return `<span style="color: ${value ? '#4caf50' : '#f44336'};">${escapeHtml(value)}</span>`;
    if (typeof value === 'number') return `<span style="color: #2196f3;">${escapeHtml(value)}</span>`;
    if (typeof value === 'string') return `<span style="color: #ff9800;">"${escapeHtml(value)}"</span>`;
    if (Array.isArray(value)) {
      if (value.length === 0) return '[]';
      return `<span style="color: #9c27b0;">[${value.length} items]</span>`;
    }
    if (typeof value === 'object') return '<span style="color: #9c27b0;">{...}</span>';
    return escapeHtml(value);
  };

  // Build attribute rows
  const attributes = Object.keys(tab).sort().map(key => {
    const value = tab[key];
    let displayValue = formatValue(value);

    // Special handling for certain fields
    if (key === 'categories' && Array.isArray(value)) {
      displayValue = value.length > 0 ? escapeHtml(value.join(', ')) : '<span style="color: #999;">none</span>';
    } else if (key === 'age' || key === 'lastAccess') {
      const ms = value;
      if (ms) {
        const seconds = Math.floor(ms / 1000);
        const minutes = Math.floor(seconds / 60);
        const hours = Math.floor(minutes / 60);
        const days = Math.floor(hours / 24);

        let timeStr = '';
        if (days > 0) timeStr = `${days}d ${hours % 24}h`;
        else if (hours > 0) timeStr = `${hours}h ${minutes % 60}m`;
        else if (minutes > 0) timeStr = `${minutes}m ${seconds % 60}s`;
        else timeStr = `${seconds}s`;

        displayValue = `${formatValue(ms)} <span style="color: #666;">(${timeStr})</span>`;
      }
    } else if (Array.isArray(value) && value.length > 0) {
      displayValue = value.map(v => formatValue(v)).join(', ');
    }

    return `
      <tr>
        <td style="font-weight: 600; padding: 8px; border-bottom: 1px solid #eee; vertical-align: top;">${escapeHtml(key)}</td>
        <td style="padding: 8px; border-bottom: 1px solid #eee; font-family: monospace; font-size: 13px;">${displayValue}</td>
      </tr>
    `;
  }).join('');

  modal.innerHTML = `
    <div class="modal-content" style="max-width: 800px; max-height: 80vh; overflow: hidden; display: flex; flex-direction: column;">
      <div class="modal-header" style="padding: 20px; border-bottom: 1px solid #eee;">
        <h2 style="margin: 0; font-size: 18px;">${t('dashboard_tabs_detailsTitle')}</h2>
        <button class="modal-close" style="position: absolute; top: 20px; right: 20px; background: none; border: none; font-size: 24px; cursor: pointer; color: #666;">×</button>
      </div>
      <div style="padding: 20px; overflow-y: auto; flex: 1;">
        <div style="margin-bottom: 20px;">
          <div style="font-size: 14px; color: #666; margin-bottom: 8px;">
            <img src="${escapeHtml(getFaviconUrl(tab.url))}" style="width: 16px; height: 16px; vertical-align: middle; margin-right: 8px;">
            <strong>${escapeHtml(tab.title)}</strong>
          </div>
          <div style="font-size: 12px; color: #999; font-family: monospace; word-break: break-all;">
            ${escapeHtml(tab.url)}
          </div>
        </div>
        <table style="width: 100%; border-collapse: collapse;">
          <thead>
            <tr>
              <th style="text-align: left; padding: 8px; border-bottom: 2px solid #ddd; background: #f5f5f5;">${t('dashboard_tabs_detailsAttribute')}</th>
              <th style="text-align: left; padding: 8px; border-bottom: 2px solid #ddd; background: #f5f5f5;">${t('dashboard_tabs_detailsValue')}</th>
            </tr>
          </thead>
          <tbody>
            ${attributes}
          </tbody>
        </table>
      </div>
      <div class="modal-footer" style="padding: 16px; border-top: 1px solid #eee; display: flex; justify-content: space-between;">
        <button class="btn btn-secondary copy-json-btn">${t('dashboard_tabs_copyJson')}</button>
        <button class="btn btn-primary close-modal-btn">${t('common_close')}</button>
      </div>
    </div>
  `;

  document.body.appendChild(modal);

  // Close handlers
  const closeModal = () => {
    closeDialog(modal);
    modal.remove();
  };
  openDialog(modal, closeModal);
  modal.querySelector('.modal-close').addEventListener('click', closeModal);
  modal.querySelector('.close-modal-btn').addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });

  // Copy JSON handler
  modal.querySelector('.copy-json-btn').addEventListener('click', () => {
    const json = JSON.stringify(tab, null, 2);
    navigator.clipboard.writeText(json).then(() => {
      const btn = modal.querySelector('.copy-json-btn');
      const originalText = btn.textContent;
      btn.textContent = t('dashboard_tabs_copied');
      setTimeout(() => {
        btn.textContent = originalText;
      }, 2000);
    });
  });
}

/** Shortcuts for the All Tabs page */
export function setupTabsKeyboardShortcuts() {
  const register = (key, description, handler, options = {}) =>
    keyboardShortcuts.register(key, handler, { category: 'tabs', context: 'tabs', description, ...options });

  // In the grid, the tab above or below is one row away
  const getRowLength = () => (isTreeMode() ? 1
    : window.getComputedStyle(document.getElementById('tabsGrid')).gridTemplateColumns.split(' ').length);
  register('arrowdown', t('dashboard_shortcut_down'), () => keyboardShortcuts.navigateFocusable('down', getRowLength()));
  register('arrowup', t('dashboard_shortcut_up'), () => keyboardShortcuts.navigateFocusable('up', getRowLength()));
  register('arrowright', t('dashboard_shortcut_nextTab'), () => keyboardShortcuts.navigateFocusable('down'));
  register('arrowleft', t('dashboard_shortcut_previousTab'), () => keyboardShortcuts.navigateFocusable('up'));

  register('enter', t('dashboard_shortcut_goToTab'), () => {
    const item = keyboardShortcuts.getFocusedItem();
    (item?.querySelector('.tree-tab-goto') || item)?.click();
  });
  register(' ', t('dashboard_shortcut_selectTab'), () => {
    keyboardShortcuts.getFocusedItem()?.querySelector('input[type="checkbox"]').click();
  });

  const isMac = navigator.platform.startsWith('Mac');
  register('a', t('dashboard_shortcut_selectAllTabs'), selectAllTabs, { requireCtrl: !isMac, requireMeta: isMac });
}

document.addEventListener('updateWindowFilter', async () => {
  await loadTabsView();

  // Restore the previous window filter selection
  const windowFilter = document.getElementById('windowFilter');
  if (windowFilter && lastWindowFilterSelection !== 'all') {
    // Check if the option still exists (window may have been closed)
    const optionExists = Array.from(windowFilter.options).some(
      opt => opt.value === lastWindowFilterSelection
    );
    if (optionExists) {
      windowFilter.value = lastWindowFilterSelection;
      filterTabs();
    }
  }
});
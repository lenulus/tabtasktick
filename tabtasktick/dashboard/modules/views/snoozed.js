// Snoozed View Module
// Handles the snoozed tabs timeline view

import { t, tPlural } from '../../../services/utils/i18n.js';
import { escapeHtml } from '../../../services/utils/html.js';
import { getFaviconUrl } from '../../../services/utils/favicon.js';
import { sendMessage } from '../../../services/utils/messages.js';
import { formatSnoozeReason } from '../../../services/utils/snoozeFormatters.js';

// Track if event listeners are already set up
let listenersInitialized = false;

export async function loadSnoozedView() {
  try {
    console.log('Loading snoozed view...');
    const snoozedTabs = await sendMessage({ action: 'getSnoozedTabs' });
    console.log('Received snoozed tabs:', snoozedTabs);
    renderSnoozedTimeline(snoozedTabs || []);

    // Set up event listeners only once
    if (!listenersInitialized) {
      setupSnoozedEventListeners();
      listenersInitialized = true;
    }
  } catch (error) {
    console.error('Failed to load snoozed tabs:', error);
    renderSnoozedTimeline([]);
  }
}

function renderSnoozedTimeline(snoozedTabs) {
  const timeline = document.getElementById('snoozedTimeline');
  timeline.innerHTML = '';

  if (snoozedTabs.length === 0) {
    timeline.innerHTML = `
      <div class="empty-state">
        <h3>${t('dashboard_snoozed_emptyTitle')}</h3>
        <p>${t('dashboard_snoozed_emptyText')}</p>
      </div>
    `;
    return;
  }

  // Separate window snoozes from individual tabs
  const { windowSnoozes, individualTabs } = separateWindowSnoozes(snoozedTabs);

  // Group by wake time
  const groups = groupSnoozedByTime([...windowSnoozes, ...individualTabs]);

  // Add timeline line
  timeline.innerHTML = '<div class="timeline-line"></div>';

  Object.entries(groups).forEach(([timeLabel, items]) => {
    const section = document.createElement('div');
    section.className = 'timeline-section';

    section.innerHTML = `
      <div class="timeline-header">
        <div class="timeline-dot"></div>
        <div class="timeline-time">${escapeHtml(timeLabel)}</div>
      </div>
      <div class="timeline-tabs">
        ${items.map(item => {
    if (item.isWindowSnooze) {
      // Render window snooze group
      return `
              <div class="window-snooze-card">
                <div class="window-snooze-header">
                  <div class="window-icon">🪟</div>
                  <div class="window-info">
                    <div class="window-title">${tPlural('dashboard_snoozed_window', item.tabs.length)}</div>
                    <div class="window-meta">
                      <span class="wake-time">🕐 ${getExactWakeTime(item.snoozeUntil)}</span>
                    </div>
                  </div>
                </div>
                <div class="window-tabs-preview">
                  ${item.tabs.slice(0, 3).map(tab => `
                    <div class="tab-preview">
                      <img src="${escapeHtml(getFaviconUrl(tab.url))}" class="tab-favicon-small">
                      <span class="tab-title-small">${escapeHtml(tab.title || tab.url)}</span>
                    </div>
                  `).join('')}
                  ${item.tabs.length > 3 ? `<div class="more-tabs">${t('dashboard_snoozed_moreTabs', String(item.tabs.length - 3))}</div>` : ''}
                </div>
                <div class="window-actions">
                  <button class="btn-small restore-window-btn" data-window-snooze-id="${escapeHtml(item.windowSnoozeId)}">${t('dashboard_snoozed_restoreWindow')}</button>
                  <button class="btn-small delete-window-btn" data-window-snooze-id="${escapeHtml(item.windowSnoozeId)}">${t('dashboard_snoozed_deleteAll')}</button>
                </div>
              </div>
            `;
    } else {
      // Render individual tab
      const reason = formatSnoozeReason(item.snoozeReason);
      return `
              <div class="tab-card ${item.groupId ? 'grouped' : ''}">
                <div class="tab-header">
                  <img src="${escapeHtml(getFaviconUrl(item.url))}" class="tab-favicon">
                  <div class="tab-title">${escapeHtml(item.title)}</div>
                </div>
                <div class="tab-url">${escapeHtml(item.url)}</div>
                <div class="tab-meta">
                  <span class="wake-time">🕐 ${getExactWakeTime(item.snoozeUntil || item.wakeTime)}</span>
                  ${item.groupId ? `<span class="group-indicator">${t('dashboard_snoozed_grouped')}</span>` : ''}
                  ${reason ? `<span class="snooze-reason">${escapeHtml(reason)}</span>` : ''}
                </div>
                <div class="tab-actions">
                  <button class="btn-small wake-btn" data-tab-id="${escapeHtml(item.id)}">${t('dashboard_snoozed_wakeNow')}</button>
                  <button class="btn-small delete-btn" data-tab-id="${escapeHtml(item.id)}" title="${t('dashboard_snoozed_deleteTitle')}">${t('common_delete')}</button>
                </div>
              </div>
            `;
    }
  }).join('')}
      </div>
    `;

    timeline.appendChild(section);
  });
}

/**
 * Separate window snoozes from individual tab snoozes
 */
function separateWindowSnoozes(snoozedTabs) {
  const windowGroups = new Map(); // windowSnoozeId -> tabs[]
  const individualTabs = [];

  for (const tab of snoozedTabs) {
    if (tab.windowSnoozeId) {
      if (!windowGroups.has(tab.windowSnoozeId)) {
        windowGroups.set(tab.windowSnoozeId, []);
      }
      windowGroups.get(tab.windowSnoozeId).push(tab);
    } else {
      individualTabs.push(tab);
    }
  }

  // Convert window groups to objects for easier rendering
  const windowSnoozes = Array.from(windowGroups.entries()).map(([windowSnoozeId, tabs]) => ({
    isWindowSnooze: true,
    windowSnoozeId,
    tabs,
    snoozeUntil: tabs[0]?.snoozeUntil // All tabs in window have same snoozeUntil
  }));

  return { windowSnoozes, individualTabs };
}

function groupSnoozedByTime(items) {
  const groups = {};
  const now = Date.now();

  items.forEach(item => {
    // Handle both tabs and window snooze objects
    const timestamp = item.snoozeUntil || item.wakeTime;
    const diff = timestamp - now;
    let label;

    if (diff <= 3600000) { // 1 hour
      label = t('dashboard_snoozed_within1Hour');
    } else if (diff <= 86400000) { // 1 day
      label = t('dashboard_snoozed_today');
    } else if (diff <= 172800000) { // 2 days
      label = t('dashboard_snoozed_tomorrow');
    } else if (diff <= 604800000) { // 1 week
      label = t('dashboard_snoozed_thisWeek');
    } else {
      label = t('dashboard_snoozed_later');
    }

    if (!groups[label]) {
      groups[label] = [];
    }
    groups[label].push(item);
  });

  return groups;
}

function getExactWakeTime(timestamp) {
  const date = new Date(timestamp);
  const now = new Date();
  
  // Format time
  const timeOptions = {
    hour: 'numeric',
    minute: '2-digit'
  };
  
  // Check if it's today, tomorrow, or later
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);
  
  const dayAfter = new Date(tomorrow);
  dayAfter.setDate(dayAfter.getDate() + 1);
  
  if (date < tomorrow) {
    return t('dashboard_snoozed_wakeAtToday', date.toLocaleTimeString(undefined, timeOptions));
  } else if (date < dayAfter) {
    return t('dashboard_snoozed_wakeAtTomorrow', date.toLocaleTimeString(undefined, timeOptions));
  } else {
    return date.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...timeOptions });
  }
}

/**
 * Changes a snoozed tab or window and shows what is left
 * @param {Object} message - Message for the background
 * @param {string} failureKey - What to say if it does not work, with the reason
 */
async function changeSnoozed(message, failureKey) {
  let failure = null;
  try {
    await sendMessage(message);
  } catch (error) {
    console.error(`${message.action} failed:`, error);
    failure = error;
  }

  // Reload either way: a window that was restored in part keeps only the tabs that did not open
  await loadSnoozedView();
  if (failure) alert(t(failureKey, failure.message));
}

function setupSnoozedEventListeners() {
  const timeline = document.getElementById('snoozedTimeline');

  if (!timeline) {
    console.error('Snoozed timeline element not found');
    return;
  }

  // Event delegation for all buttons
  timeline.addEventListener('click', async (e) => {
    if (e.target.classList.contains('wake-btn')) {
      await changeSnoozed(
        { action: 'wakeSnoozedTab', tabId: e.target.dataset.tabId },
        'dashboard_snoozed_wakeTabFailed'
      );
    } else if (e.target.classList.contains('delete-btn')) {
      if (confirm(t('dashboard_snoozed_confirmDeleteTab'))) {
        await changeSnoozed(
          { action: 'deleteSnoozedTab', tabId: e.target.dataset.tabId },
          'dashboard_snoozed_deleteTabFailed'
        );
      }
    } else if (e.target.classList.contains('restore-window-btn')) {
      await changeSnoozed(
        { action: 'restoreWindow', windowSnoozeId: e.target.dataset.windowSnoozeId },
        'dashboard_snoozed_restoreWindowFailed'
      );
    } else if (e.target.classList.contains('delete-window-btn')) {
      if (confirm(t('dashboard_snoozed_confirmDeleteWindow'))) {
        await changeSnoozed(
          { action: 'deleteWindow', windowSnoozeId: e.target.dataset.windowSnoozeId },
          'dashboard_snoozed_deleteWindowFailed'
        );
      }
    }
  });
}

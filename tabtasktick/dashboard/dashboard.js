// Dashboard JavaScript for TabMaster Pro

/* global SnoozeModal, initializeExportImport */
// Globals that snooze-modal.js and export-import.js set. dashboard.html loads them before this file

// Note: Most utility functions and constants are now used directly in view modules
// Main dashboard.js only imports what it needs for coordination

import state from './modules/core/state.js';

// Console capture for logging
import { initConsoleCapture } from '../services/utils/console-capture.js';
initConsoleCapture();

// Internationalization
import { t, tPlural, localizeDocument } from '../services/utils/i18n.js';
import { escapeHtml, safeColor } from '../services/utils/html.js';

// Import shared utilities
import {
  clearSelection,
  getSelectedTabIds,
  selectAllTabs,
  showNotification
} from './modules/core/shared-utils.js';
import { openDialog, closeDialog } from './modules/core/dialog.js';
import { sendMessage } from '../services/utils/messages.js';
import { formatActionCounts } from '../services/utils/activityFormatter.js';
import { formatDuration } from '../services/utils/duration.js';
import { formatLeftOpen } from '../services/utils/snoozeFormatters.js';

// Window name service for consistent window name handling
import { getWindowNames } from '../services/utils/WindowNameService.js';

// Phase 10: Keyboard shortcuts system
import keyboardShortcuts from './modules/keyboard-shortcuts.js';
import helpModal from './modules/help-modal.js';

// Tasks view modules
import { showNewTaskModal, reloadTasksView } from './modules/views/tasks-base.js';

// Import view modules
import {
  loadTabsView,
  filterTabs,
  setTabsViewMode,
  setupTabsKeyboardShortcuts
} from './modules/views/tabs.js';
import { loadOverviewData, cleanupCharts } from './modules/views/overview.js';
import {
  loadRulesView,
  openRuleModal
} from './modules/views/rules.js';
import { loadGroupsView, groupTabsByDomain, ungroupAllTabs } from './modules/views/groups.js';
import { loadSnoozedView } from './modules/views/snoozed.js';
import { loadHistoryView } from './modules/views/history.js';
import { loadCollectionsView, saveCurrentWindow } from './modules/views/collections.js';

// ============================================================================
// State Management
// ============================================================================

// Note: All state is now managed through the state module
// Access state with: state.get('propertyName')
// Update state with: state.set('propertyName', value)
// Subscribe to changes with: state.subscribe(['propertyName'], callback)

// ============================================================================
// Initialization
// ============================================================================

// Store modal instances outside of state to preserve their methods
let snoozeModalInstance = null;

// Use window.addEventListener to ensure all scripts are loaded
window.addEventListener('load', async () => {
  localizeDocument('dashboard_docTitle');
  await initializeDashboard();
  setupEventListeners();
  setupNavigation();

  // Handle deep linking from URL parameters
  handleDeepLink();

  // Initialize snooze modal - should be available after window load
  if (typeof SnoozeModal !== 'undefined') {
    console.log('Initializing SnoozeModal');
    snoozeModalInstance = new SnoozeModal();
  } else {
    console.error('SnoozeModal class not found after window load');
  }

  // Phase 10: Initialize keyboard shortcuts
  setupKeyboardShortcuts();

  // Refresh data every 30 seconds, but not while a name is edited in the view
  setInterval(() => {
    if (!document.activeElement?.isContentEditable) refreshData();
  }, 30000);
  
  // Handle window resize with debouncing
  let resizeTimeout;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimeout);
    resizeTimeout = setTimeout(() => {
      // Resize charts if they exist
      const activityChart = state.get('activityChart');
      const domainsChart = state.get('domainsChart');
      if (activityChart && typeof activityChart.resize === 'function') {
        activityChart.resize();
      }
      if (domainsChart && typeof domainsChart.resize === 'function') {
        domainsChart.resize();
      }
    }, 250);
  });
});

async function initializeDashboard() {
  await loadOverviewData();
}


// ============================================================================
// Navigation
// ============================================================================

function setActiveNavItem(view) {
  document.querySelectorAll('.nav-item').forEach(nav => {
    nav.classList.toggle('active', nav.dataset.view === view);
  });
}

function navigateToView(view, filter = null) {
  switchView(view, filter);
  setActiveNavItem(view);

  // Sync URL state: hash drives the view, ?filter= persists the filter across
  // refresh and back/forward. Hash assignment creates the history entry; then
  // replaceState patches the search params on that same entry so the URL fully
  // reflects this transition. Assigning the same hash is a no-op.
  const params = new URLSearchParams(window.location.search);
  if (filter) {
    params.set('filter', filter);
  } else {
    params.delete('filter');
  }
  const newSearch = params.toString() ? `?${params.toString()}` : '';

  if (window.location.hash.substring(1) !== view) {
    window.location.hash = view;
  }
  if (window.location.search !== newSearch) {
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${newSearch}#${view}`);
  }
}

function setupNavigation() {
  const navItems = document.querySelectorAll('.nav-item');

  navItems.forEach(item => {
    item.addEventListener('click', (e) => {
      e.preventDefault();
      // Pass null to signal nav click - resets filters for tabs view
      navigateToView(item.dataset.view, null);
    });
  });

  // Setup stat card navigation (overview page deep links)
  const statCards = document.querySelectorAll('.stat-card-link');
  statCards.forEach(card => {
    card.addEventListener('click', (e) => {
      e.preventDefault();
      const navigate = card.dataset.navigate;
      if (!navigate) return;
      // Special case: "duplicates" navigates to tabs view with duplicates filter
      if (navigate === 'duplicates') {
        navigateToView('tabs', 'duplicates');
      } else {
        navigateToView(navigate);
      }
    });
  });

  // Sync UI when user navigates browser history (back/forward) or hash
  // is changed externally. No-op if already on the target view.
  window.addEventListener('hashchange', () => {
    const hash = window.location.hash.substring(1) || 'overview';
    if (state.get('currentView') === hash) return;
    const filter = new URLSearchParams(window.location.search).get('filter');
    switchView(hash, filter);
    setActiveNavItem(hash);
  });
}

function handleDeepLink() {
  // Get filter from URL params (e.g., ?filter=duplicates)
  const urlParams = new URLSearchParams(window.location.search);
  const filter = urlParams.get('filter');

  // Get view from URL hash (e.g., #groups)
  const hash = window.location.hash.substring(1);

  // Switch to the specified view if provided
  if (hash) {
    console.log('Deep link detected - view:', hash, 'filter:', filter);
    switchView(hash, filter);
    setActiveNavItem(hash);
  }
}

function switchView(view, filter = null) {
  console.log('Switching to view:', view, 'with filter:', filter);
  
  // Cleanup previous view
  const previousView = state.get('currentView');
  if (previousView === 'overview' && view !== 'overview') {
    // Cleanup charts when leaving overview
    cleanupCharts();
  }
  
  // Hide all views
  const allViews = document.querySelectorAll('.view');
  console.log('Found views:', allViews.length);
  allViews.forEach(v => v.classList.remove('active'));
  
  // Show selected view
  const targetView = document.getElementById(view);
  if (!targetView) {
    console.error('View not found:', view);
    return;
  }
  targetView.classList.add('active');
  state.set('currentView', view);
  
  // Load view-specific data
  switch(view) {
  case 'overview':
    loadOverviewData(filter);
    break;
  case 'tabs':
    loadTabsView(filter);
    break;
  case 'groups':
    loadGroupsView();
    break;
  case 'snoozed':
    loadSnoozedView();
    break;
  case 'history':
    loadHistoryView();
    break;
  case 'rules':
    loadRulesView();
    break;
  case 'export-import':
    if (typeof initializeExportImport === 'function') {
      initializeExportImport();
    }
    break;
  case 'collections':
    loadCollectionsView();
    break;
  case 'tasks':
    reloadTasksView(); // Board or list, whichever was shown last
    break;
  }
}

// ============================================================================
// Event Listeners
// ============================================================================

function setupEventListeners() {
  // Settings button
  document.getElementById('openSettings')?.addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  // Keyboard Shortcuts button
  document.getElementById('openKeyboardShortcuts')?.addEventListener('click', () => {
    helpModal.show();
  });

  // Quick Organize
  document.getElementById('quickOrganize')?.addEventListener('click', openQuickOrganize);
  
  // Refresh
  document.getElementById('refreshData')?.addEventListener('click', refreshData);
  
  // Search, filter and sort
  document.getElementById('searchTabs')?.addEventListener('input', filterTabs);
  document.getElementById('filterTabs')?.addEventListener('change', filterTabs);
  document.getElementById('windowFilter')?.addEventListener('change', filterTabs);
  document.getElementById('sortTabs')?.addEventListener('change', filterTabs);
  
  // View toggle
  document.querySelectorAll('#tabs .view-toggle-btn').forEach(btn => {
    btn.addEventListener('click', () => setTabsViewMode(btn.dataset.view));
  });

  // Ungroup all
  document.getElementById('ungroupAll')?.addEventListener('click', ungroupAllTabs);
  
  // Group by domain
  document.getElementById('groupByDomain')?.addEventListener('click', groupTabsByDomain);
  
  // Wake all snoozed
  document.getElementById('wakeAll')?.addEventListener('click', wakeAllSnoozed);
  
  // Analytics period
  document.getElementById('analyticsPeriod')?.addEventListener('change', (e) => {
    // loadAnalyticsView(); // TODO: implement analytics view
  });
  
  // Modal close buttons
  document.getElementById('closeQuickOrganize')?.addEventListener('click', closeQuickOrganizeModal);
  
  // Quick organize execute
  document.getElementById('executeOrganize')?.addEventListener('click', executeQuickOrganize);
  document.getElementById('cancelOrganize')?.addEventListener('click', closeQuickOrganizeModal);
  
  
  // Bulk toolbar buttons
  document.getElementById('selectAll')?.addEventListener('click', selectAllTabs);
  document.getElementById('clearSelection')?.addEventListener('click', clearSelection);
  
  // Bulk action buttons in toolbar
  document.querySelectorAll('#bulkToolbar .bulk-action-btn').forEach(btn => {
    btn.addEventListener('click', () => executeBulkAction(btn.dataset.action));
  });
  
  // Collections view - Save Current Window button
  document.getElementById('saveCurrentWindow')?.addEventListener('click', saveCurrentWindow);

  // Tasks view - Create New Task button
  document.getElementById('createNewTask')?.addEventListener('click', showNewTaskModal);

  setupTasksViewToggle();
}

// ============================================================================
// Tasks View Toggle
// ============================================================================

function setupTasksViewToggle() {
  const kanbanBtn = document.getElementById('tasksViewKanban');
  const listBtn = document.getElementById('tasksViewList');
  const kanbanContainer = document.getElementById('tasksKanbanContainer');
  const listContainer = document.getElementById('tasksListContainer');

  if (!kanbanBtn || !listBtn) return;

  kanbanBtn.addEventListener('click', () => {
    // Update buttons
    kanbanBtn.classList.add('active');
    listBtn.classList.remove('active');

    // Update containers
    kanbanContainer.style.display = 'block';
    kanbanContainer.classList.add('active');
    listContainer.style.display = 'none';
    listContainer.classList.remove('active');

    // Save preference
    state.set('tasksViewPreference', 'kanban');

    reloadTasksView();
  });

  listBtn.addEventListener('click', () => {
    // Update buttons
    listBtn.classList.add('active');
    kanbanBtn.classList.remove('active');

    // Update containers
    listContainer.style.display = 'block';
    listContainer.classList.add('active');
    kanbanContainer.style.display = 'none';
    kanbanContainer.classList.remove('active');

    // Save preference
    state.set('tasksViewPreference', 'list');

    reloadTasksView();
  });
}

// ============================================================================
// Modal Functions
// ============================================================================

async function openQuickOrganize() {
  const modal = document.getElementById('quickOrganizeModal');
  modal.querySelectorAll('.option-count').forEach(count => {
    count.textContent = '';
  });
  openDialog(modal, closeQuickOrganizeModal);

  try {
    const { duplicates, domainGroups, inactiveTabIds, unusedTabs } = await sendMessage({ action: 'getQuickOrganizePreview' });
    document.getElementById('dupeCount').textContent = t('dashboard_organize_dupeCount', String(duplicates));
    document.getElementById('domainGroupCount').textContent = tPlural('dashboard_organize_groupCount', domainGroups);
    document.getElementById('inactiveCount').textContent = tPlural('dashboard_organize_tabCount', inactiveTabIds.length);
    document.getElementById('unusedCount').textContent = tPlural('dashboard_organize_tabCount', unusedTabs);
  } catch (error) {
    console.error('Failed to count what can be organized:', error);
  }
}

function closeQuickOrganizeModal() {
  closeDialog(document.getElementById('quickOrganizeModal'));
}

async function executeQuickOrganize() {
  const isChecked = id => document.getElementById(id).checked;
  const counts = {}; // Tabs per action
  closeQuickOrganizeModal();

  try {
    if (isChecked('orgCloseDupes')) {
      counts['close-duplicates'] = await sendMessage({ action: 'closeDuplicates' });
    }
    if (isChecked('orgSnoozeInactive')) {
      const { inactiveTabIds } = await sendMessage({ action: 'getQuickOrganizePreview' }); // Without closed duplicates
      if (inactiveTabIds.length > 0) {
        counts.snooze = (await sendMessage({ action: 'snoozeTabs', tabIds: inactiveTabIds, minutes: 7 * 24 * 60, reason: 'quick_organize' })).count;
      }
    }
    if (isChecked('orgGroupDomains')) {
      const { results } = await sendMessage({ action: 'groupByDomain', scope: 'per_window' });
      counts.group = results.reduce((sum, step) => sum + (step.success ? step.tabCount : 0), 0);
    }
    if (isChecked('orgSuspendUnused')) {
      counts.suspend = (await sendMessage({ action: 'suspendInactiveTabs' })).suspended;
    }

    const done = Object.fromEntries(Object.entries(counts).filter(([, count]) => count > 0));
    if (Object.keys(done).length > 0) {
      showNotification(t('dashboard_organize_done', formatActionCounts(done)), 'success');
    } else {
      showNotification(t('dashboard_organize_nothing'), 'info');
    }
  } catch (error) {
    console.error('Quick Organize failed:', error);
    showNotification(t('dashboard_organize_failed', error.message), 'error');
  }
  await refreshData();
}

async function executeBulkAction(action) {
  const openTabIds = new Set((await chrome.tabs.query({})).map(tab => tab.id));
  const tabIds = getSelectedTabIds().filter(id => openTabIds.has(id)); // The list may be outdated
  if (tabIds.length === 0) {
    showNotification(t('dashboard_notify_tabsGone'), 'warning');
    await loadTabsView();
    return;
  }

  switch (action) {
  case 'close':
    await closeTabs(tabIds);
    break;
  case 'snooze':
    await showSnoozeDialog(tabIds);
    break;
  case 'group':
    await groupTabs(tabIds);
    break;
  case 'move':
    await showMoveToWindowDialog(tabIds);
    break;
  }
}

// ============================================================================
// Tab Management Functions
// ============================================================================

/**
 * Has the background change the selected tabs, and tells what was done and what was not
 *
 * @param {Object} message - Message to the background, with the `tabIds`
 * @param {Function} describeDone - Gets the reply and returns the text for the tabs that were changed
 * @param {string} failureKey - Key of the text for when nothing was changed, with the reason as its placeholder
 */
async function changeSelectedTabs(message, describeDone, failureKey) {
  if (message.tabIds.length > 50) {
    showProgressIndicator(t('dashboard_progress_processingTabs', [String(message.tabIds.length)]));
  }

  try {
    const result = await sendMessage(message);
    if (result.failed > 0) {
      showNotification(tPlural('dashboard_notify_partlyDone', result.failed, describeDone(result)), 'warning');
    } else {
      showNotification(describeDone(result), 'success');
    }
    clearSelection();
  } catch (error) {
    console.error(`${message.action} failed:`, error);
    showNotification(t(failureKey, error.message), 'error');
  } finally {
    hideProgressIndicator();
  }
  await loadTabsView();
}

async function closeTabs(tabIds) {
  if (tabIds.length > 10 && !await askToConfirm(tPlural('dashboard_confirm_closeTitle', tabIds.length))) return;

  await changeSelectedTabs({ action: 'closeTabs', tabIds },
    ({ count }) => tPlural('dashboard_notify_closedTabs', count), 'dashboard_notify_closeTabsFailed');
}

async function groupTabs(tabIds) {
  const name = prompt(t('dashboard_prompt_groupName'));
  if (name === null) return; // Cancelled

  const groupName = name.trim() || t('dashboard_group_untitled');
  await changeSelectedTabs({ action: 'groupTabs', tabIds, groupName },
    ({ count }) => t('dashboard_notify_groupCreated', [groupName, String(count)]), 'dashboard_notify_groupTabsFailed');
}

async function showMoveToWindowDialog(tabIds) {
  // Get all windows
  const windows = await chrome.windows.getAll({ populate: true });
  const currentWindowId = (await chrome.windows.getCurrent()).id;
  
  // Get window names from service
  const windowNames = await getWindowNames();
  const { windowInfo } = window;
  
  // Get current tab info to determine source window
  const firstTabId = Array.isArray(tabIds) ? tabIds[0] : tabIds;
  const sourceTab = await chrome.tabs.get(firstTabId);
  const sourceWindowId = sourceTab.windowId;
  
  // Create dialog HTML
  const dialogHtml = `
    <div class="modal-overlay" id="moveWindowDialog">
      <div class="modal-content" style="max-width: 400px;">
        <div class="modal-header">
          <h2>${t('dashboard_moveDialog_title', [tPlural('dashboard_count_tabs', tabIds.length)])}</h2>
          <button class="modal-close">&times;</button>
        </div>
        <div class="modal-body" style="padding: 20px;">
          <div class="window-list" style="display: flex; flex-direction: column; gap: 8px;">
            ${windows.map(win => {
    const name = windowInfo?.windowNameMap?.get(win.id) ||
                          windowNames[win.id] ||
                          (win.id === currentWindowId ? t('dashboard_moveDialog_currentWindow') : t('dashboard_moveDialog_windowName', [String(win.id)]));
    const tabCount = win.tabs ? win.tabs.length : 0;
    const isSource = win.id === sourceWindowId;
    const windowColor = windowInfo?.windowColorMap?.get(win.id) || '#999';

    return `
                <button class="window-option"
                        data-window-id="${escapeHtml(win.id)}"
                        style="padding: 12px; border: 1px solid #e0e0e0; border-radius: 8px;
                               background: white; text-align: left; cursor: pointer; display: flex;
                               align-items: center; gap: 10px; transition: all 0.2s;
                               ${isSource ? 'opacity: 0.5; cursor: not-allowed;' : ''}"
                        ${isSource ? 'disabled' : ''}>
                  <div style="width: 12px; height: 12px; border-radius: 50%; background: ${safeColor(windowColor, '#999')}; flex-shrink: 0;"></div>
                  <div style="flex: 1;">
                    <div style="font-weight: 500;">${escapeHtml(name)}</div>
                    <div style="font-size: 12px; color: #666; margin-top: 4px;">
                      ${tPlural('dashboard_count_tabs', tabCount)}
                      ${isSource ? ` ${t('dashboard_moveDialog_currentLocation')}` : ''}
                    </div>
                  </div>
                </button>
              `;
  }).join('')}
            <button class="window-option"
                    data-window-id="new"
                    style="padding: 12px; border: 2px dashed #667eea; border-radius: 8px;
                           background: #f8f9ff; text-align: left; cursor: pointer; display: flex;
                           align-items: center; gap: 10px; transition: all 0.2s;">
              <div style="width: 12px; height: 12px; display: flex; align-items: center;
                          justify-content: center; color: #667eea; font-weight: bold;">+</div>
              <div style="flex: 1;">
                <div style="font-weight: 500; color: #667eea;">${t('dashboard_moveDialog_createNew')}</div>
              </div>
            </button>
          </div>
        </div>
      </div>
    </div>
  `;
  
  // Add dialog to DOM
  document.body.insertAdjacentHTML('beforeend', dialogHtml);
  
  // Add event listeners
  const dialog = document.getElementById('moveWindowDialog');
  const close = () => {
    closeDialog(dialog);
    dialog.remove();
  };
  openDialog(dialog, close);
  dialog.querySelector('.modal-close').addEventListener('click', close);

  // Add hover effect for non-disabled buttons
  dialog.querySelectorAll('.window-option:not([disabled])').forEach(btn => {
    btn.addEventListener('mouseenter', () => {
      btn.style.background = '#f8f9fa';
      btn.style.borderColor = '#667eea';
    });
    btn.addEventListener('mouseleave', () => {
      btn.style.background = btn.dataset.windowId === 'new' ? '#f8f9ff' : 'white';
      btn.style.borderColor = btn.dataset.windowId === 'new' ? '#667eea' : '#e0e0e0';
    });
  });
  
  // Handle window selection
  dialog.querySelectorAll('.window-option:not([disabled])').forEach(btn => {
    btn.addEventListener('click', async () => {
      const targetWindowId = btn.dataset.windowId === 'new' ? 'new' : parseInt(btn.dataset.windowId);
      close();

      await changeSelectedTabs({ action: 'moveToWindow', tabIds, targetWindowId }, ({ count }) => {
        const windowName = targetWindowId === 'new' ? t('dashboard_moveDialog_newWindow') :
          (windowInfo?.windowNameMap?.get(targetWindowId) ||
                           windowNames[targetWindowId] ||
                           t('dashboard_moveDialog_windowName', [String(targetWindowId)]));
        return t('dashboard_notify_movedTabs', [tPlural('dashboard_count_tabs', count), windowName]);
      }, 'dashboard_notify_moveSelectedFailed');
    });
  });

  // Handle clicking outside
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) close();
  });
}

async function showSnoozeDialog(tabIds) {
  // Phase 8.3: Use message passing for ONE execution path (architecture fix)
  try {
    // THIN UI Layer: Send message to background for detection (business logic)
    const { operations, summary } = await sendMessage({
      action: 'detectSnoozeOperations',
      tabIds
    });

    if (operations.length === 0) {
      showNotification(t('dashboard_notify_noTabsToSnooze'), 'warning');
      return;
    }

    // Try to initialize if not already done
    if (!snoozeModalInstance && typeof SnoozeModal !== 'undefined') {
      console.log('Initializing SnoozeModal on demand');
      snoozeModalInstance = new SnoozeModal();

      // Expose formatters to window for SnoozeModal
      // These are loaded via module script in dashboard.html
      if (window.formatSnoozeTitle) {
        // Formatters already loaded
      }
    }

    if (!snoozeModalInstance || typeof snoozeModalInstance.show !== 'function') {
      console.error('SnoozeModal not initialized properly');
      showNotification(t('dashboard_notify_snoozeUnavailable'), 'error');
      return;
    }

    // Show modal with operations and summary (new format)
    snoozeModalInstance.show({ operations, summary });

    // Set up modal callbacks
    snoozeModalInstance.onSnooze = async (snoozeData) => {
      try {
        const { timestamp, operations, summary } = snoozeData;

        // THIN UI Layer: Send message to background for execution (ONE execution path)
        const result = await sendMessage({
          action: 'executeSnoozeOperations',
          operations,
          snoozeUntil: timestamp,
          options: {
            reason: 'manual',
            // restorationMode will be pulled from settings by background handler
          }
        });

        const { windowsSnoozed, tabsSnoozed } = result.summary;
        if (result.success && tabsSnoozed > 0) {
          const duration = formatDuration(timestamp - Date.now());
          const isOnlyWindows = windowsSnoozed > 0 && summary.individualTabCount === 0;

          let message;
          if (isOnlyWindows) {
            message = t('dashboard_notify_snoozedWindows', [tPlural('dashboard_count_windows', windowsSnoozed), duration]);
          } else {
            message = t('dashboard_notify_snoozedTabs', [tPlural('dashboard_count_tabs', tabsSnoozed), duration]);
          }

          const leftOpen = formatLeftOpen(result.leftOpen);
          showNotification([message, leftOpen].filter(Boolean).join(' '), leftOpen ? 'warning' : 'success');
        } else if (result.success) {
          showNotification(formatLeftOpen(result.leftOpen), 'warning');
        } else {
          showNotification(t('dashboard_notify_snoozeErrors', [String(result.errors.length)]), 'warning');
        }

        // Clear selection and reload data
        clearSelection();
        await refreshData();
      } catch (error) {
        console.error('Failed to snooze:', error);
        showNotification(t('dashboard_notify_snoozeFailed'), 'error');
      }
    };

    snoozeModalInstance.onCancel = () => {
      // Modal handles its own cleanup
    };
  } catch (error) {
    console.error('Failed to detect snooze operations:', error);
    showNotification(t('dashboard_notify_prepareSnoozeFailed'), 'error');
  }
}

// ============================================================================
// Dialog Functions
// ============================================================================

/**
 * Asks the user before something is done
 * @param {string} title - What will be done, as a question
 * @returns {Promise<boolean>} Whether they agreed
 */
function askToConfirm(title) {
  const modal = document.getElementById('confirmModal');
  document.getElementById('confirmTitle').textContent = title;

  return new Promise((resolve) => {
    const answer = (isConfirmed) => {
      closeDialog(modal);
      resolve(isConfirmed);
    };
    document.getElementById('confirmProceed').onclick = () => answer(true);
    document.getElementById('confirmCancel').onclick = () => answer(false);
    modal.onclick = (e) => {
      if (e.target === modal) answer(false);
    };
    openDialog(modal, () => answer(false));
  });
}

// ============================================================================
// Helper Functions
// ============================================================================

async function refreshData() {
  const view = state.get('currentView') || 'overview';
  switch(view) {
  case 'overview':
    await loadOverviewData();
    break;
  case 'tabs':
    await loadTabsView();
    break;
  case 'groups':
    await loadGroupsView();
    break;
  case 'snoozed':
    await loadSnoozedView();
    break;
  case 'history':
    await loadHistoryView();
    break;
  case 'rules':
    await loadRulesView();
    break;
  }
}

function showProgressIndicator(message) {
  document.getElementById('progressText').textContent = message;
  document.getElementById('progressOverlay').style.display = 'flex';
}

function hideProgressIndicator() {
  document.getElementById('progressOverlay').style.display = 'none';
}

async function wakeAllSnoozed() {
  try {
    const { failedCount } = await sendMessage({ action: 'wakeAllSnoozed' });
    if (failedCount > 0) {
      showNotification(tPlural('popup_notify_stillSnoozed', failedCount), 'warning');
    } else {
      showNotification(t('dashboard_notify_wakeAllSuccess'), 'success');
    }
    await refreshData();
  } catch (error) {
    console.error('Failed to wake snoozed tabs:', error);
    showNotification(t('dashboard_notify_wakeAllFailed'), 'error');
  }
}

// ============================================================================
// Keyboard Shortcuts Setup (Phase 10)
// ============================================================================

function setupKeyboardShortcuts() {
  // Global Navigation Shortcuts
  keyboardShortcuts.register('g>c', () => {
    navigateToView('collections');
  }, {
    category: 'navigation',
    description: t('dashboard_shortcut_goTo', t('dashboard_nav_collections'))
  });

  keyboardShortcuts.register('g>t', () => {
    navigateToView('tasks');
  }, {
    category: 'navigation',
    description: t('dashboard_shortcut_goTo', t('dashboard_nav_tasks'))
  });

  keyboardShortcuts.register('g>a', () => {
    navigateToView('tabs');
  }, {
    category: 'navigation',
    description: t('dashboard_shortcut_goTo', t('dashboard_nav_allTabs'))
  });

  keyboardShortcuts.register('g>s', () => {
    chrome.runtime.openOptionsPage();
  }, {
    category: 'navigation',
    description: t('dashboard_shortcut_openSettings')
  });

  // Help Modal
  keyboardShortcuts.register('?', () => {
    helpModal.show();
  }, {
    category: 'general',
    description: t('dashboard_shortcut_showHelp'),
    requireShift: true
  });

  // Search Focus
  keyboardShortcuts.register('/', () => {
    const searchInput = document.querySelector('.view.active .search-input');
    if (searchInput) {
      searchInput.focus();
    }
  }, {
    category: 'general',
    description: t('dashboard_shortcut_focusSearch')
  });

  // Escape - Clear search, deselect items, close modals
  keyboardShortcuts.register('escape', () => {
    // Clear search
    const searchInput = document.querySelector('.view.active .search-input');
    if (searchInput && searchInput.value) {
      searchInput.value = '';
      searchInput.dispatchEvent(new Event('input'));
      return;
    }

    // Clear selection
    const selectedTabs = state.get('selectedTabs');
    if (selectedTabs && selectedTabs.size > 0) {
      clearSelection();
      return;
    }

    // Clear keyboard focus
    document.activeElement.blur();
  }, {
    category: 'general',
    description: t('dashboard_shortcut_clear')
  });

  setupTabsKeyboardShortcuts();

  console.log('Keyboard shortcuts initialized');
}

// ============================================================================
// Message Handling
// ============================================================================

// Listen for messages from background script
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'openRuleModal' && message.rule) {
    // Handle async operations in IIFE to avoid returning a Promise
    (async () => {
      // Switch to rules view if not already there
      if (state.get('currentView') !== 'rules') {
        navigateToView('rules');
        await loadRulesView();
      }

      // Open the rule modal with the provided template
      openRuleModal(message.rule);

      sendResponse({ success: true });
    })();

    return true; // Keep the message channel open for async response
  }
  // Don't return anything - let other listeners handle this message
});

// Notify background that dashboard is ready
chrome.runtime.sendMessage({ action: 'dashboardReady' }).catch(() => {
  // Ignore errors if background isn't listening
});

// Check for pending rule template on load
(async () => {
  const { pendingRuleTemplate } = await chrome.storage.local.get('pendingRuleTemplate');
  if (pendingRuleTemplate) {
    // Clear it from storage
    await chrome.storage.local.remove('pendingRuleTemplate');

    // Switch to rules view
    if (state.get('currentView') !== 'rules') {
      navigateToView('rules');
      await loadRulesView();
    }

    // Open modal with template
    setTimeout(() => {
      openRuleModal(pendingRuleTemplate);
    }, 500); // Small delay to ensure rules view is fully loaded
  }
})();

// Popup JavaScript for TabTaskTick

/* global SnoozeModal */
// SnoozeModal is a global that ../components/snooze-modal.js sets. popup.html loads that before
// this module, so it is not imported here.

// ============================================================================
// Imports
// ============================================================================

import { exitTestMode } from '../services/execution/TestModeService.js';
import { initConsoleCapture } from '../services/utils/console-capture.js';
import { setPendingAction } from '../services/execution/SidePanelNavigationService.js';
import { t, tPlural, localizeDocument } from '../services/utils/i18n.js';
import { escapeHtml } from '../services/utils/html.js';
import { getFaviconUrl } from '../services/utils/favicon.js';
import { formatNothingToGroup } from '../services/utils/activityFormatter.js';
import { formatDuration } from '../services/utils/duration.js';
import { formatLeftOpen } from '../services/utils/snoozeFormatters.js';
import { groupSnoozedByPeriod } from '../services/utils/snoozedPeriods.js';
import { sendMessage } from '../services/utils/messages.js';
import { ignoreWhileRunning } from '../services/utils/serialQueue.js';
import { undo } from '../services/utils/undo.js';
import { initializeClosedTabs, loadClosedToday, showClosedDuplicates } from './popup-closed-tabs.js';
import * as ReviewPromptService from '../services/execution/ReviewPromptService.js';

// Initialize console capture immediately
initConsoleCapture();

// ============================================================================
// DOM Elements
// ============================================================================

const elements = {
  // Statistics
  totalTabs: document.getElementById('totalTabs'),
  groupedTabs: document.getElementById('groupedTabs'),
  snoozedTabs: document.getElementById('snoozedTabs'),
  duplicates: document.getElementById('duplicates'),

  // Collections & Tasks
  testModeBanner: document.getElementById('testModeBanner'),
  collectionsBanner: document.getElementById('collectionsBanner'),
  bannerClose: document.getElementById('bannerClose'),

  // Review prompt
  reviewPromptBanner: document.getElementById('reviewPromptBanner'),
  reviewPromptStep1: document.getElementById('reviewPromptStep1'),
  reviewPromptStep2Positive: document.getElementById('reviewPromptStep2Positive'),
  reviewPromptStep2Negative: document.getElementById('reviewPromptStep2Negative'),
  reviewPromptYes: document.getElementById('reviewPromptYes'),
  reviewPromptNo: document.getElementById('reviewPromptNo'),
  reviewPromptDismiss: document.getElementById('reviewPromptDismiss'),
  reviewPromptRate: document.getElementById('reviewPromptRate'),
  reviewPromptLater: document.getElementById('reviewPromptLater'),
  reviewPromptGithub: document.getElementById('reviewPromptGithub'),
  reviewPromptDecline: document.getElementById('reviewPromptDecline'),
  saveWindowBtn: document.getElementById('saveWindowBtn'),
  collectionsCount: document.getElementById('collectionsCount'),
  tasksCount: document.getElementById('tasksCount'),

  // Action Buttons
  closeDuplicates: document.getElementById('closeDuplicates'),
  groupByDomain: document.getElementById('groupByDomain'),
  snoozeCurrent: document.getElementById('snoozeCurrent'),
  snoozeWindow: document.getElementById('snoozeWindow'),
  suspendInactive: document.getElementById('suspendInactive'),

  // Sections
  snoozeOptions: document.getElementById('snoozeOptions'),
  rulesList: document.getElementById('rulesList'),
  snoozedList: document.getElementById('snoozedList'),
  snoozedSection: document.getElementById('snoozedSection'),
  snoozedCount: document.getElementById('snoozedCount'),

  // Header
  settingsBtn: document.getElementById('settingsBtn'),
  debugBtn: document.getElementById('debugBtn'),

  // Footer
  dashboard: document.getElementById('dashboard'),
  export: document.getElementById('export'),
  import: document.getElementById('import'),
  testPanel: document.getElementById('testPanel'),
  help: document.getElementById('help'),

  // Badge
  duplicateBadge: document.getElementById('duplicateBadge'),

  // Snoozed tabs
  wakeAllBtn: document.getElementById('wakeAllBtn'),

  // Rules management
  manageRulesBtn: document.getElementById('manageRulesBtn'),
};

// ============================================================================
// Global Variables
// ============================================================================

let snoozeModal = null;
let currentTab = null;

// ============================================================================
// Initialization
// ============================================================================

document.addEventListener('DOMContentLoaded', async () => {
  localizeDocument();
  await showBar().catch(error => console.error('Failed to show the bar at the top:', error));
  document.body.classList.remove('loading');

  snoozeModal = new SnoozeModal();
  setupEventListeners();
  initializeClosedTabs({ showNotification, showAll: () => openDashboard('closed'), onReopened: loadStatistics });
  await Promise.all([
    loadCurrentTab(),
    loadStatistics(),
    loadCollectionsAndTasks(),
    loadRules(),
    loadClosedToday(),
    loadSnoozedTabs(),
    setupDeveloperFeatures()
  ]);

  // Refresh data every 5 seconds
  setInterval(async () => {
    await loadCollectionsAndTasks();
    await loadStatistics();
    await loadSnoozedTabs();
    await loadClosedToday();
  }, 5000);
});

// ============================================================================
// The Bar at the Top
// ============================================================================

const MAX_WAIT_FOR_TIP_MS = 500;

/**
 * Shows one bar above the buttons at most: the warning that Test Mode is on, or else the review
 * prompt, or else "Try Collections". Everything below it moves down, so this is decided once, before
 * the popup is shown. A bar that comes later would move the buttons just as the user clicks one
 */
async function showBar() {
  if (await isTestModeActive()) {
    elements.testModeBanner.classList.remove('hidden');
  } else if (await maybeShowReviewPrompt()) {
    return;
  } else if (await shouldSuggestCollections()) {
    elements.collectionsBanner.classList.remove('hidden');
  }
}

/** "Try Collections" is for users who have no collection. Dismissed, it stays away for a week */
async function shouldSuggestCollections() {
  const { bannerDismissed = 0 } = await chrome.storage.local.get('bannerDismissed');
  if (Date.now() - bannerDismissed < 7 * 24 * 60 * 60 * 1000) return false;

  const hasNone = sendMessage({ action: 'getCollections' })
    .then(({ collections }) => collections.length === 0)
    .catch(error => {
      console.error('Failed to count the collections:', error);
      return false;
    });
  // The background may have to start first. The buttons are more important than a tip
  const isTooLate = new Promise(resolve => setTimeout(resolve, MAX_WAIT_FOR_TIP_MS, false));
  return Promise.race([hasNone, isTooLate]);
}

async function isTestModeActive() {
  const { testModeActive } = await chrome.storage.local.get('testModeActive');
  return Boolean(testModeActive);
}

// ============================================================================
// Data Loading Functions
// ============================================================================

/**
 * Setup developer features visibility based on Developer Mode setting
 * Hides debug buttons when Developer Mode is OFF, and the test panel also where it is missing:
 * package-ext.sh leaves it out of the released extension
 */
async function setupDeveloperFeatures() {
  try {
    const { developerMode } = await chrome.storage.local.get('developerMode');

    // Hide or show debug-related buttons based on developer mode
    if (elements.debugBtn) {
      elements.debugBtn.style.display = developerMode ? '' : 'none';
    }
    if (elements.testPanel) {
      const showTestPanel = developerMode && await isInstalled('test-panel/test-panel.html');
      elements.testPanel.style.display = showTestPanel ? '' : 'none';
    }
  } catch (error) {
    console.error('Failed to setup developer features:', error);
  }
}

/** Checks whether the extension contains a file */
async function isInstalled(path) {
  try {
    return (await fetch(chrome.runtime.getURL(path))).ok;
  } catch {
    return false;
  }
}

async function loadCollectionsAndTasks() {
  try {
    const [{ collections }, { tasks }] = await Promise.all([
      sendMessage({ action: 'getCollections' }),
      sendMessage({ action: 'getTasks' })
    ]);

    const activeCollections = collections.filter(c => c.isActive).length;
    showNumber(elements.collectionsCount, collections.length,
      t('popup_collectionsDetail', [String(activeCollections), String(collections.length - activeCollections)]));

    const countTasks = status => String(tasks.filter(task => task.status === status).length);
    showNumber(elements.tasksCount, tasks.length, t('popup_tasksDetail', [countTasks('open'), countTasks('active')]));
  } catch (error) {
    console.error('Failed to load collections and tasks:', error);
    for (const element of [elements.collectionsCount, elements.tasksCount]) showNumber(element, '-', t('common_errorLoading'));
  }
}

/** Shows one of the numbers, and more about it when the user points at it */
function showNumber(element, number, details) {
  element.textContent = number;
  element.closest('.stat').title = details;
}

async function loadCurrentTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    currentTab = tab;
  } catch (error) {
    console.error('Failed to load current tab:', error);
  }
}

async function loadStatistics() {
  try {
    const stats = await sendMessage({ action: 'getStatistics' });
    
    // Update counts
    elements.totalTabs.textContent = stats.totalTabs;
    elements.groupedTabs.textContent = stats.groupedTabs;
    elements.snoozedTabs.textContent = stats.snoozedTabs;
    elements.duplicates.textContent = stats.duplicates;
    
    // Update duplicate badge
    if (stats.duplicates > 0) {
      elements.duplicateBadge.textContent = stats.duplicates;
      elements.duplicateBadge.classList.add('show');
    } else {
      elements.duplicateBadge.classList.remove('show');
    }
  } catch (error) {
    console.error('Failed to load statistics:', error);
    showNotification(t('popup_notify_loadStatsFailed'), 'error');
  }
}

async function loadRules() {
  try {
    const response = await sendMessage({ action: 'getRules' });
    // Handle both old format (direct array) and new format (wrapped), ensure it's always an array
    const rules = Array.isArray(response)
      ? response
      : (Array.isArray(response?.rules) ? response.rules : []);
    updateRulesList(rules);
  } catch (error) {
    console.error('Failed to load rules:', error);
  }
}

async function loadSnoozedTabs() {
  try {
    const response = await sendMessage({ action: 'getSnoozedTabs' });
    // Handle both direct array and wrapped format, ensure it's always an array
    const snoozedTabs = Array.isArray(response)
      ? response
      : (Array.isArray(response?.snoozedTabs) ? response.snoozedTabs : []);
    updateSnoozedList(snoozedTabs);
  } catch (error) {
    console.error('Failed to load snoozed tabs:', error);
  }
}

// ============================================================================
// UI Update Functions
// ============================================================================

function updateRulesList(rules) {
  elements.rulesList.innerHTML = '';
  
  if (rules.length === 0) {
    elements.rulesList.innerHTML = `
      <div class="empty-state">
        <p>${t('popup_rules_empty')}</p>
      </div>
    `;
    return;
  }
  
  rules.forEach(rule => {
    const ruleEl = document.createElement('div');
    ruleEl.className = `rule-item ${!rule.enabled ? 'disabled' : ''}`;
    ruleEl.innerHTML = `
      <div class="rule-name">
        <div class="rule-indicator ${!rule.enabled ? 'inactive' : ''}"></div>
        <span>${escapeHtml(rule.name)}</span>
      </div>
      <label class="toggle-switch">
        <input type="checkbox" data-rule-id="${escapeHtml(rule.id)}" ${rule.enabled ? 'checked' : ''}>
        <span class="toggle-slider"></span>
      </label>
    `;

    // Add toggle event listener
    const toggleInput = ruleEl.querySelector('input[type="checkbox"]');
    toggleInput.addEventListener('change', () => toggleRule(rule.id));
    
    elements.rulesList.appendChild(ruleEl);
  });
}

function updateSnoozedList(snoozedTabs) {
  // Update count
  elements.snoozedCount.textContent = snoozedTabs.length;

  // Show/hide section and wake all button
  if (snoozedTabs.length === 0) {
    elements.snoozedSection.style.display = 'none';
    return;
  }

  elements.snoozedSection.style.display = 'block';

  // Show/hide wake all button
  if (elements.wakeAllBtn) {
    elements.wakeAllBtn.style.display = snoozedTabs.length > 0 ? 'flex' : 'none';
  }
  elements.snoozedList.innerHTML = '';

  groupSnoozedByPeriod(snoozedTabs).forEach(group => {
    // Add group header
    const groupHeader = document.createElement('div');
    groupHeader.className = 'snoozed-group-header';
    groupHeader.innerHTML = `
      <span class="group-title">${escapeHtml(group.title)}</span>
      <span class="group-count">(${group.items.length})</span>
    `;
    elements.snoozedList.appendChild(groupHeader);

    // Add items in group (windows or individual tabs)
    group.items.forEach(item => {
      if (item.isWindowSnooze) {
        // Render window snooze group
        const windowEl = createWindowSnoozeElement(item);
        elements.snoozedList.appendChild(windowEl);
      } else {
        // Render individual tab
        const tabEl = createSnoozedTabElement(item);
        elements.snoozedList.appendChild(tabEl);
      }
    });
  });
}

/**
 * Create DOM element for window snooze group
 */
function createWindowSnoozeElement(windowSnooze) {
  const windowEl = document.createElement('div');
  windowEl.className = 'snoozed-window';

  const timeRemaining = getTimeRemaining(windowSnooze.snoozeUntil || windowSnooze.wakeTime);
  const tabCount = windowSnooze.tabs.length;

  windowEl.innerHTML = `
    <div class="snoozed-window-icon">🪟</div>
    <div class="snoozed-info">
      <div class="snoozed-title">${tPlural('popup_snoozed_windowLabel', tabCount)}</div>
      <div class="snoozed-time">${timeRemaining}</div>
    </div>
    <div class="snoozed-actions">
      <button class="snoozed-action wake-window-btn" data-window-snooze-id="${escapeHtml(windowSnooze.windowSnoozeId)}" title="${t('popup_snoozed_restoreWindow')}">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <circle cx="12" cy="12" r="10"></circle>
          <polyline points="12 6 12 12 16 14"></polyline>
        </svg>
      </button>
      <button class="snoozed-action delete-window-btn" data-window-snooze-id="${escapeHtml(windowSnooze.windowSnoozeId)}" title="${t('popup_snoozed_deleteWindow')}">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <line x1="18" y1="6" x2="6" y2="18"></line>
          <line x1="6" y1="6" x2="18" y2="18"></line>
        </svg>
      </button>
    </div>
  `;

  // Add action event listeners
  const wakeBtn = windowEl.querySelector('.wake-window-btn');
  const deleteBtn = windowEl.querySelector('.delete-window-btn');

  wakeBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    await restoreWindowSnooze(windowSnooze.windowSnoozeId);
  });

  deleteBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (confirm(tPlural('popup_confirm_deleteWindow', tabCount))) {
      await deleteWindowSnooze(windowSnooze.windowSnoozeId);
    }
  });

  return windowEl;
}

/**
 * Create DOM element for individual snoozed tab
 */
function createSnoozedTabElement(tab) {
  const tabEl = document.createElement('div');
  tabEl.className = 'snoozed-tab';

  const timeRemaining = getTimeRemaining(tab.wakeTime || tab.snoozeUntil);

  tabEl.innerHTML = `
    <img src="${escapeHtml(getFaviconUrl(tab.url))}" class="snoozed-favicon">
    <div class="snoozed-info">
      <div class="snoozed-title" title="${escapeHtml(tab.title)}">${escapeHtml(tab.title)}</div>
      <div class="snoozed-time">${timeRemaining}</div>
    </div>
    <div class="snoozed-actions">
      <button class="snoozed-action wake-btn" data-tab-id="${escapeHtml(tab.id)}" title="${t('popup_snoozed_wakeNow')}">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <circle cx="12" cy="12" r="10"></circle>
          <polyline points="12 6 12 12 16 14"></polyline>
        </svg>
      </button>
      <button class="snoozed-action reschedule-btn" data-tab-id="${escapeHtml(tab.id)}" title="${t('popup_snoozed_reschedule')}">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <polyline points="1 4 1 10 7 10"></polyline>
          <path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"></path>
        </svg>
      </button>
      <button class="snoozed-action delete-btn" data-tab-id="${escapeHtml(tab.id)}" title="${t('common_delete')}">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <line x1="18" y1="6" x2="6" y2="18"></line>
          <line x1="6" y1="6" x2="18" y2="18"></line>
        </svg>
      </button>
    </div>
  `;

  // Add action event listeners
  const wakeBtn = tabEl.querySelector('.wake-btn');
  const rescheduleBtn = tabEl.querySelector('.reschedule-btn');
  const deleteBtn = tabEl.querySelector('.delete-btn');

  wakeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    wakeSnoozedTab(tab.id || tab.url); // Use URL as fallback ID
  });

  rescheduleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    rescheduleSnoozedTab(tab);
  });

  deleteBtn.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (confirm(t('popup_confirm_deleteTab', [tab.title]))) {
      await deleteSnoozedTab(tab.id || tab.url);
    }
  });

  return tabEl;
}

// ============================================================================
// Event Listeners
// ============================================================================

function setupEventListeners() {
  // Test Mode Banner
  document.getElementById('exitTestModeBtn')?.addEventListener('click', handleExitTestMode);

  // Collections & Tasks
  elements.bannerClose?.addEventListener('click', handleBannerDismiss);
  elements.saveWindowBtn?.addEventListener('click', handleSaveWindow);

  // Review prompt
  setupReviewPromptListeners();

  // Quick Actions
  elements.closeDuplicates.addEventListener('click', handleCloseDuplicates);
  elements.groupByDomain.addEventListener('click', handleGroupByDomain);
  elements.snoozeCurrent.addEventListener('click', handleSnoozeCurrentToggle);
  elements.snoozeWindow.addEventListener('click', handleSnoozeWindow);
  elements.suspendInactive.addEventListener('click', ignoreWhileRunning(handleSuspendInactive));

  // Header Actions
  elements.settingsBtn.addEventListener('click', openSettings);
  elements.debugBtn?.addEventListener('click', copyDebugInfo);

  // Snoozed tabs actions
  elements.wakeAllBtn?.addEventListener('click', handleWakeAll);

  // Rules management
  elements.manageRulesBtn?.addEventListener('click', openRulesManager);

  // Numbers: each one opens its page on the dashboard
  document.querySelectorAll('.stat').forEach(stat => {
    stat.addEventListener('click', () => openDashboard(stat.dataset.dashboardView, stat.dataset.filter));
  });

  // Footer Actions
  elements.dashboard.addEventListener('click', () => openDashboard());
  elements.export.addEventListener('click', openExportModal);
  elements.import.addEventListener('click', openImportModal);
  elements.testPanel?.addEventListener('click', openTestPanel);
  elements.help.addEventListener('click', openHelp);
}

/**
 * Fade a banner out, then hide it via the `.hidden` class.
 * Single source of truth for the banner fade-out sequence used by the
 * Collections banner, the test-mode banner, and the review prompt.
 */
function fadeOutAndHide(el, ms = 300) {
  if (!el) return;
  el.style.opacity = '0';
  setTimeout(() => {
    el.classList.add('hidden');
    el.style.opacity = '1';
  }, ms);
}

async function handleBannerDismiss() {
  try {
    // Save dismissal timestamp
    await chrome.storage.local.set({
      bannerDismissed: Date.now()
    });

    // Hide banner with fade animation
    fadeOutAndHide(elements.collectionsBanner);
  } catch (error) {
    console.error('Failed to dismiss banner:', error);
  }
}

// ============================================================================
// Review Prompt (implementation plan §6)
// ============================================================================

/**
 * Shows Step 1, if it is time to ask for a review.
 *
 * @returns {Promise<boolean>} Whether it is shown
 */
async function maybeShowReviewPrompt() {
  try {
    const { eligible, version } = await ReviewPromptService.shouldPrompt();
    if (!eligible) return false;

    await ReviewPromptService.markShown(); // Notes when, and how often
    renderReviewStep1(version);
    elements.reviewPromptBanner.classList.remove('hidden');
    return true;
  } catch (error) {
    console.error('Failed to evaluate review prompt:', error);
    return false;
  }
}

/**
 * Show Step 1. `version` ('fresh' | 'after_defer') selects the copy variant.
 */
function renderReviewStep1(version) {
  // Override the load-time localized question (data-i18n) with the version-specific
  // copy: 'after_defer' gets the re-show wording, everything else the fresh wording.
  const question = document.getElementById('reviewPromptQuestion');
  if (question) {
    question.textContent =
      version === 'after_defer'
        ? t('reviewPrompt_step1_question_afterDefer')
        : t('reviewPrompt_step1_question');
  }
  showReviewStep('reviewPromptStep1');
}

/**
 * Toggle which inner step block is visible inside the review prompt banner.
 */
function showReviewStep(stepId) {
  [elements.reviewPromptStep1, elements.reviewPromptStep2Positive, elements.reviewPromptStep2Negative]
    .forEach((el) => el?.classList.toggle('hidden', el.id !== stepId));
}

/**
 * Wire all review-prompt button handlers (outcomes per implementation plan §6.5).
 */
function setupReviewPromptListeners() {
  // Step 1: 👍 Yes → swap to Step-2 positive (no outcome recorded yet).
  elements.reviewPromptYes?.addEventListener('click', () => {
    showReviewStep('reviewPromptStep2Positive');
  });

  // Step 1: 👎 Not yet → record thumbsDown, swap to Step-2 negative.
  elements.reviewPromptNo?.addEventListener('click', async () => {
    await ReviewPromptService.recordOutcome({ step: 1, action: 'thumbsDown' });
    showReviewStep('reviewPromptStep2Negative');
  });

  // Step 1: Dismiss × → record dismiss, fade out.
  elements.reviewPromptDismiss?.addEventListener('click', async () => {
    await ReviewPromptService.recordOutcome({ step: 1, action: 'dismiss' });
    fadeOutAndHide(elements.reviewPromptBanner);
  });

  // Step 2a: Rate → record rated, then open the Web Store review page.
  // Await BEFORE chrome.tabs.create: creating the tab closes the popup and would
  // abort an un-awaited storage write, re-prompting a user who already rated.
  elements.reviewPromptRate?.addEventListener('click', async () => {
    await ReviewPromptService.recordOutcome({ step: 2, action: 'rated' });
    chrome.tabs.create({ url: ReviewPromptService.URLS.review });
  });

  // Step 2a: Maybe later → record later, fade out.
  elements.reviewPromptLater?.addEventListener('click', async () => {
    await ReviewPromptService.recordOutcome({ step: 2, action: 'later' });
    fadeOutAndHide(elements.reviewPromptBanner);
  });

  // Step 2b: Open GitHub issue → record github, then open the feedback page.
  elements.reviewPromptGithub?.addEventListener('click', async () => {
    await ReviewPromptService.recordOutcome({ step: 2, action: 'github' });
    chrome.tabs.create({ url: ReviewPromptService.URLS.feedback });
  });

  // Step 2b: No thanks → record noThanks, fade out.
  elements.reviewPromptDecline?.addEventListener('click', async () => {
    await ReviewPromptService.recordOutcome({ step: 2, action: 'noThanks' });
    fadeOutAndHide(elements.reviewPromptBanner);
  });
}

async function handleExitTestMode() {
  try {
    // Use service to exit test mode (single source of truth)
    const result = await exitTestMode({ source: 'popup_ui' });

    if (result.success) {
      // Hide banner with fade animation (UI concern only)
      fadeOutAndHide(elements.testModeBanner);

      console.log('Test mode disabled from popup');
    }
  } catch (error) {
    console.error('Failed to exit test mode:', error);
  }
}

async function handleSaveWindow() {
  try {
    // Get current window ID for the action data
    const currentWindow = await chrome.windows.getCurrent();

    // Open side panel with create collection action
    await openSidePanel({
      action: 'createCollection',
      actionData: { windowId: currentWindow.id }
    });
  } catch (error) {
    console.error('Failed to open save window modal:', error);
    showNotification(t('popup_notify_sidePanelFailed'), 'error');
  }
}

// ============================================================================
// Action Handlers
// ============================================================================

async function handleCloseDuplicates() {
  try {
    const button = elements.closeDuplicates;
    button.disabled = true;
    
    const { closedCount, closedAt } = await sendMessage({ action: 'closeDuplicates' });

    if (closedCount === 0) showNotification(t('popup_notify_noDuplicates'), 'info');
    await showClosedDuplicates(closedCount, closedAt);
    await loadStatistics();
  } catch (error) {
    console.error('Failed to close duplicates:', error);
    showNotification(t('popup_notify_closeDuplicatesFailed'), 'error');
  } finally {
    elements.closeDuplicates.disabled = false;
  }
}

async function handleGroupByDomain() {
  try {
    const button = elements.groupByDomain;
    button.disabled = true;

    // Get current window to only group tabs in this window
    const currentWindow = await chrome.windows.getCurrent();

    const { summary, keptInGroups, undoId } = await sendMessage({ action: 'groupByDomain', windowId: currentWindow.id });
    const undoAction = {
      label: t('common_undo'),
      onClick: async () => {
        const { message, type } = await undo([undoId]);
        showNotification(message, type);
        await loadStatistics();
      }
    };

    if (summary?.groupsCreated > 0) {
      showNotification(tPlural('popup_notify_createdGroups', summary.groupsCreated), 'success', undoAction);
    } else if (summary?.groupsReused > 0) {
      showNotification(tPlural('popup_notify_extendedGroups', summary.groupsReused), 'success', undoAction);
    } else {
      showNotification(formatNothingToGroup(t('popup_notify_noTabsToGroup'), keptInGroups), 'info');
    }

    await loadStatistics();
  } catch (error) {
    console.error('Failed to group tabs:', error);
    showNotification(t('popup_notify_groupTabsFailed'), 'error');
  } finally {
    elements.groupByDomain.disabled = false;
  }
}

function handleSnoozeCurrentToggle() {
  // Check if bulk selection is active
  const selectedTabs = getSelectedTabs();
  
  if (selectedTabs.length > 0) {
    // Bulk snooze
    snoozeModal.show(selectedTabs);
  } else if (currentTab) {
    // Single tab snooze
    snoozeModal.show([currentTab]);
  }
  
  // Set up modal callbacks
  snoozeModal.onSnooze = async (snoozeData) => {
    await handleSnoozeTabs(snoozeData);
  };
  
  snoozeModal.onCancel = () => {
    // Modal handles its own cleanup
  };
}

async function handleSnoozeTabs(snoozeData) {
  try {
    const { timestamp, presetId, tabIds, tabCount } = snoozeData;
    const duration = timestamp - Date.now();
    const minutes = Math.round(duration / 60000);
    
    const isCurrentTab = tabIds.length === 1 && tabIds[0] === currentTab?.id;
    const { count, leftOpen } = await sendMessage(isCurrentTab
      ? { action: 'snoozeCurrent', minutes }
      : { action: 'snoozeTabs', tabIds, minutes });

    if (leftOpen.length > 0) {
      showNotification(formatLeftOpen(leftOpen), 'warning');
      if (count === 0) return;
    } else {
      showNotification(tPlural('popup_notify_tabsSnoozed', count, [formatDuration(duration)]), 'success');
    }
    
    // Clear selection if bulk snooze
    if (tabCount > 1) {
      clearSelection();
    }
    
    // Refresh statistics
    await loadStatistics();
    await loadSnoozedTabs();
    
    // Close popup after single tab snooze
    if (tabCount === 1 && tabIds[0] === currentTab?.id) {
      setTimeout(() => window.close(), 1000);
    }
  } catch (error) {
    console.error('Failed to snooze tabs:', error);
    showNotification(t('popup_notify_snoozeTabsFailed'), 'error');
  }
}

/**
 * Phase 8.3: Snooze entire current window
 * Uses message passing for ONE execution path (architecture fix)
 */
async function handleSnoozeWindow() {
  try {
    // Get all tabs in current window
    const currentWindow = await chrome.windows.getCurrent({ populate: true });
    const tabIds = currentWindow.tabs.map(t => t.id);

    if (tabIds.length === 0) {
      showNotification(t('popup_notify_noTabsToSnooze'), 'warning');
      return;
    }

    // THIN UI Layer: Send message to background for detection (business logic)
    const { operations, summary } = await sendMessage({
      action: 'detectSnoozeOperations',
      tabIds
    });

    if (operations.length === 0) {
      showNotification(t('popup_notify_noTabsToSnooze'), 'warning');
      return;
    }

    // Show modal with operations and summary (new format)
    snoozeModal.show({ operations, summary });

    // Set up modal callbacks
    snoozeModal.onSnooze = async (snoozeData) => {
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

        if (result.leftOpen.length > 0) {
          showNotification(formatLeftOpen(result.leftOpen), 'warning');
          await loadSnoozedTabs();
        } else if (result.success) {
          const duration = formatDuration(timestamp - Date.now());
          const { windowCount, individualTabCount } = summary;

          let message;
          if (windowCount > 0 && individualTabCount === 0) {
            message = tPlural('popup_notify_windowsSnoozed', windowCount, [duration]);
          } else {
            message = tPlural('popup_notify_totalTabsSnoozed', result.summary.tabsSnoozed, [duration]);
          }

          showNotification(message, 'success');

          // Refresh statistics
          await loadStatistics();
          await loadSnoozedTabs();

          // Close popup after window snooze
          setTimeout(() => window.close(), 1000);
        } else {
          showNotification(tPlural('popup_notify_snoozeErrors', result.errors.length), 'warning');
        }
      } catch (error) {
        console.error('Failed to snooze window:', error);
        showNotification(t('popup_notify_snoozeWindowFailed'), 'error');
      }
    };

    snoozeModal.onCancel = () => {
      // Modal handles its own cleanup
    };
  } catch (error) {
    console.error('Failed to prepare window snooze:', error);
    showNotification(t('popup_notify_prepareSnoozeFailed'), 'error');
  }
}

async function rescheduleSnoozedTab(tab) {
  // Show modal for rescheduling
  snoozeModal.show([tab]);

  snoozeModal.onSnooze = async (snoozeData) => {
    try {
      await sendMessage({
        action: 'rescheduleSnoozedTab',
        tabId: tab.id,
        snoozeUntil: snoozeData.timestamp
      });

      showNotification(t('popup_notify_tabRescheduled'), 'success');
      await loadSnoozedTabs();
    } catch (error) {
      console.error('Failed to reschedule tab:', error);
      showNotification(t('popup_notify_rescheduleFailed'), 'error');
    }
  };
}

function getSelectedTabs() {
  // Check if we're in the dashboard context with bulk selection
  // For the popup, we'll only handle the current tab
  // The dashboard handles bulk selection through its own implementation
  return [];
}

function clearSelection() {
  // Not needed in popup context
  // Dashboard handles its own selection clearing
}

async function handleWakeAll() {
  try {
    const result = await sendMessage({ action: 'wakeAllSnoozed' });
    const count = result.count || 0;
    const failedCount = result.failedCount || 0;

    if (count > 0 || failedCount > 0) {
      if (failedCount > 0) {
        showNotification(tPlural('popup_notify_stillSnoozed', failedCount), 'error');
      } else {
        showNotification(tPlural('popup_notify_restoredTabs', count), 'success');
      }
      // Refresh the snoozed tabs list
      await loadSnoozedTabs();
      await loadStatistics();
    } else {
      showNotification(t('popup_notify_noSnoozedToRestore'), 'info');
    }
  } catch (error) {
    console.error('Failed to wake all snoozed tabs:', error);
    showNotification(t('popup_notify_wakeAllFailed'), 'error');
  }
}

async function handleSuspendInactive() {
  try {
    const { id: windowId } = await chrome.windows.getCurrent();
    const { suspended } = await sendMessage({ action: 'suspendInactiveTabs', windowId });
    if (suspended > 0) {
      showNotification(tPlural('popup_notify_suspended', suspended), 'success');
    } else {
      showNotification(t('popup_notify_noInactive'), 'info');
    }
    await loadStatistics();
  } catch (error) {
    console.error('Failed to suspend tabs:', error);
    showNotification(t('popup_notify_suspendFailed'), 'error');
  }
}

async function toggleRule(ruleId) {
  try {
    const { timePassed } = await sendMessage({ action: 'toggleRule', ruleId });
    await loadRules();
    // No notification needed, unless the rule stays off
    if (timePassed) showNotification(t('common_ruleTimePassed'), 'warning');
  } catch (error) {
    console.error('Failed to toggle rule:', error);
    showNotification(t('popup_notify_toggleRuleFailed'), 'error');
  }
}

async function wakeSnoozedTab(tabId) {
  try {
    await sendMessage({ action: 'wakeSnoozedTab', tabId });
    await loadSnoozedTabs();
    showNotification(t('popup_notify_tabRestored'), 'success');
  } catch (error) {
    console.error('Failed to wake tab:', error);
    showNotification(t('popup_notify_wakeTabFailedDetail', [error.message]), 'error');
  }
}

async function deleteSnoozedTab(tabId) {
  try {
    await sendMessage({ action: 'deleteSnoozedTab', tabId });
    await loadSnoozedTabs();
    showNotification(t('popup_notify_snoozedTabDeleted'), 'success');
  } catch (error) {
    console.error('Failed to delete tab:', error);
    showNotification(t('popup_notify_deleteTabFailedDetail', [error.message]), 'error');
  }
}

async function restoreWindowSnooze(windowSnoozeId) {
  try {
    await sendMessage({ action: 'restoreWindow', windowSnoozeId });
    showNotification(t('popup_notify_windowRestored'), 'success');
  } catch (error) {
    console.error('Failed to restore window:', error);
    showNotification(t('popup_notify_restoreWindowFailedDetail', [error.message]), 'error');
  }

  // Refresh either way: a partial restore leaves only the tabs that did not open
  await loadSnoozedTabs();
  await loadStatistics();
}

async function deleteWindowSnooze(windowSnoozeId) {
  try {
    await sendMessage({ action: 'deleteWindow', windowSnoozeId });
    await loadSnoozedTabs();
    await loadStatistics();
    showNotification(t('popup_notify_snoozedWindowDeleted'), 'success');
  } catch (error) {
    console.error('Failed to delete window:', error);
    showNotification(t('popup_notify_deleteWindowFailedDetail', [error.message]), 'error');
  }
}

// ============================================================================
// Debug Information
// ============================================================================

async function copyDebugInfo() {
  try {
    // Collect all debug information
    const debugInfo = {
      timestamp: new Date().toISOString(),
      browser: {
        userAgent: navigator.userAgent,
        platform: navigator.platform,
        language: navigator.language,
        manifest: chrome.runtime.getManifest()
      },
      permissions: {},
      state: {},
      errors: [],
      diagnostics: {}
    };

    // Check permissions
    try {
      const permissions = await chrome.permissions.getAll();
      debugInfo.permissions = permissions;
    } catch (e) {
      debugInfo.errors.push({ context: 'permissions', error: e.message });
    }

    // Get snoozed tabs with full details
    try {
      const snoozedTabs = await sendMessage({ action: 'getSnoozedTabs' });
      debugInfo.state.snoozedTabs = {
        count: snoozedTabs?.length || 0,
        tabs: snoozedTabs?.map(tab => ({
          id: tab.id,
          url: tab.url,
          title: tab.title,
          wakeTime: tab.wakeTime,
          snoozeUntil: tab.snoozeUntil,
          wakeInto: tab.wakeInto,
          snoozeReason: tab.snoozeReason,
          favicon: tab.favicon || tab.favIconUrl,
          hasId: !!tab.id,
          hasWakeTime: !!tab.wakeTime,
          hasSnoozeUntil: !!tab.snoozeUntil,
          wakeTimeDate: tab.wakeTime ? new Date(tab.wakeTime).toISOString() : null,
          snoozeUntilDate: tab.snoozeUntil ? new Date(tab.snoozeUntil).toISOString() : null,
          isOverdue: tab.wakeTime ? tab.wakeTime < Date.now() : false
        }))
      };
    } catch (e) {
      debugInfo.errors.push({ context: 'getSnoozedTabs', error: e.message, stack: e.stack });
    }

    // Get current tabs with details
    try {
      const tabs = await chrome.tabs.query({});
      const windows = await chrome.windows.getAll();
      const groups = await chrome.tabGroups?.query({}) || [];
      // Get duplicate count from statistics (uses service)
      const stats = await sendMessage({ action: 'getStatistics' });

      debugInfo.state.tabs = {
        total: tabs.length,
        byWindow: tabs.reduce((acc, tab) => {
          acc[tab.windowId] = (acc[tab.windowId] || 0) + 1;
          return acc;
        }, {}),
        byStatus: {
          active: tabs.filter(t => t.active).length,
          pinned: tabs.filter(t => t.pinned).length,
          muted: tabs.filter(t => t.mutedInfo?.muted).length,
          discarded: tabs.filter(t => t.discarded).length,
          audible: tabs.filter(t => t.audible).length,
          grouped: tabs.filter(t => t.groupId !== -1).length
        },
        windows: windows.map(w => ({
          id: w.id,
          type: w.type,
          state: w.state,
          focused: w.focused,
          tabsCount: w.tabs?.length
        })),
        groups: groups.map(g => ({
          id: g.id,
          title: g.title,
          color: g.color,
          collapsed: g.collapsed,
          windowId: g.windowId
        })),
        duplicates: stats?.duplicates || 0
      };
    } catch (e) {
      debugInfo.errors.push({ context: 'chrome.tabs.query', error: e.message, stack: e.stack });
    }

    // Get storage data with sizes
    try {
      const storage = await chrome.storage.local.get(null);
      debugInfo.state.storage = {
        keys: Object.keys(storage),
        sizes: {},
        rules: {
          count: storage.rules?.length || 0,
          enabled: storage.rules?.filter(r => r.enabled).length || 0,
          withTriggers: storage.rules?.filter(r => r.trigger).length || 0
        },
        snoozedTabsInStorage: storage.snoozedTabs?.length || 0,
        activityLog: storage.activityLog?.length || 0,
        statistics: storage.statistics,
        settings: storage.settings,
        testModeActive: storage.testModeActive || false,
        scheduledTriggers: storage.scheduledTriggers?.length || 0
      };

      // Calculate approximate sizes
      for (const key of Object.keys(storage)) {
        try {
          debugInfo.state.storage.sizes[key] = JSON.stringify(storage[key]).length;
        } catch (e) {
          debugInfo.state.storage.sizes[key] = 'Error calculating size';
        }
      }

      // Get total storage usage
      if (chrome.storage.local.getBytesInUse) {
        debugInfo.state.storage.totalBytes = await chrome.storage.local.getBytesInUse();
        debugInfo.state.storage.quotaBytes = chrome.storage.local.QUOTA_BYTES;
        debugInfo.state.storage.usagePercent = ((debugInfo.state.storage.totalBytes / chrome.storage.local.QUOTA_BYTES) * 100).toFixed(2) + '%';
      }
    } catch (e) {
      debugInfo.errors.push({ context: 'chrome.storage.local', error: e.message, stack: e.stack });
    }

    // Test various message handlers
    debugInfo.diagnostics.messageTests = {};

    // Test ping
    try {
      const pingStart = Date.now();
      const testResult = await sendMessage({ action: 'ping' });
      debugInfo.diagnostics.messageTests.ping = {
        success: !!testResult,
        responseTime: Date.now() - pingStart,
        response: testResult
      };
    } catch (e) {
      debugInfo.diagnostics.messageTests.ping = { error: e.message };
    }

    // Test getRules
    try {
      const rulesResult = await sendMessage({ action: 'getRules' });
      debugInfo.diagnostics.messageTests.getRules = {
        success: true,
        count: rulesResult?.length || 0
      };
    } catch (e) {
      debugInfo.diagnostics.messageTests.getRules = { error: e.message };
    }

    // Test getStatistics
    try {
      const statsResult = await sendMessage({ action: 'getStatistics' });
      debugInfo.diagnostics.messageTests.getStatistics = {
        success: true,
        hasData: !!statsResult
      };
    } catch (e) {
      debugInfo.diagnostics.messageTests.getStatistics = { error: e.message };
    }

    // Check for alarms
    try {
      const alarms = await chrome.alarms.getAll();
      debugInfo.state.alarms = alarms.map(a => ({
        name: a.name,
        scheduledTime: new Date(a.scheduledTime).toISOString(),
        periodInMinutes: a.periodInMinutes
      }));
    } catch (e) {
      debugInfo.errors.push({ context: 'chrome.alarms', error: e.message });
    }

    // What the background has written to the console, also before it was last stopped
    try {
      debugInfo.diagnostics.recentBackgroundLogs = (await sendMessage({ action: 'getConsoleLogs' })).logs;
    } catch (e) {
      debugInfo.errors.push({ context: 'getConsoleLogs', error: e.message });
    }


    // Format as JSON
    const debugText = JSON.stringify(debugInfo, null, 2);

    // Copy to clipboard
    await navigator.clipboard.writeText(debugText);

    showNotification(t('popup_notify_debugCopied'), 'success');
    console.log('Debug info:', debugInfo);

  } catch (error) {
    console.error('Failed to collect debug info:', error);
    showNotification(t('popup_notify_debugFailed'), 'error');
  }
}

// ============================================================================
// Settings and Navigation
// ============================================================================

function openSettings() {
  chrome.runtime.openOptionsPage();
}

async function openDashboard(view = 'overview', filter = null) {
  let url = chrome.runtime.getURL('dashboard/dashboard.html');

  // Add filter parameter first (before hash)
  if (filter) {
    url += `?filter=${filter}`;
  }

  // Add view parameter after query params
  if (view) {
    url += `#${view}`;
  }

  // Count this as an engaged dashboard-open from the popup (review-prompt gate).
  // MUST be awaited before chrome.tabs.create: creating the tab closes the popup
  // and tears down this context, which would abort an un-awaited storage write —
  // losing the engagement counter that feeds the not_enough_engagement gate.
  await ReviewPromptService.trackDashboardOpenFromPopup();

  chrome.tabs.create({ url });
}

/**
 * Open side panel with an optional action
 * Centralized helper to avoid duplicate side panel opening logic
 *
 * @param {Object} options - Options for opening side panel
 * @param {string} [options.action] - Action for panel to execute ('createCollection', etc.)
 * @param {Object} [options.actionData] - Additional data for the action
 * @param {boolean} [options.closePopup=true] - Whether to close popup after opening
 */
async function openSidePanel(options = {}) {
  const { action, actionData, closePopup = true } = options;

  try {
    const currentWindow = await chrome.windows.getCurrent();

    // Store pending action BEFORE opening panel to avoid race condition
    // The side panel will consume this after initialization
    if (action) {
      await setPendingAction(action, actionData);
    }

    // Open side panel (popup has user gesture)
    await chrome.sidePanel.open({ windowId: currentWindow.id });

    // Also send message as fallback for when panel is already open and listening
    if (action) {
      chrome.runtime.sendMessage({
        action: 'openSidePanelWithAction',
        data: {
          panelAction: action,
          ...actionData
        }
      });
    }

    // Close popup after opening side panel (unless disabled)
    if (closePopup) {
      window.close();
    }
  } catch (error) {
    console.error('Failed to open side panel:', error);
    showNotification(t('popup_notify_sidePanelFailed'), 'error');
  }
}

function openRulesManager() {
  // Open dashboard directly to the rules view
  openDashboard('rules');
}

// ============================================================================
// Backup/Restore Modal Functions
// ============================================================================

async function openExportModal() {
  // Open dashboard with backup/restore view
  const dashboardUrl = chrome.runtime.getURL('dashboard/dashboard.html#export-import');
  chrome.tabs.create({ url: dashboardUrl });
  window.close();
}

function closeExportModal() {
  document.body.classList.remove('modal-open');
  document.getElementById('exportBackdrop').style.display = 'none';
  document.getElementById('exportModal').style.display = 'none';
}

async function openImportModal() {
  // Open dashboard with backup/restore view
  const dashboardUrl = chrome.runtime.getURL('dashboard/dashboard.html#export-import');
  chrome.tabs.create({ url: dashboardUrl });
  window.close();
}

function openHelp() {
  // Repo root renders the README (overview, features, getting started) — the
  // wiki it used to point at was empty.
  chrome.tabs.create({ url: 'https://github.com/lenulus/tabtasktick#readme' });
}

async function openTestPanel() {
  try {
    // Switch to test panel (but don't open from background - no user gesture there)
    const response = await chrome.runtime.sendMessage({
      action: 'setSidePanel',
      panel: 'test',
      open: false  // Changed to false - we'll open from popup instead
    });

    if (!response?.success) {
      throw new Error(response?.error || 'Failed to switch to test panel');
    }

    // Open the side panel (has user gesture in popup)
    await openSidePanel({});
  } catch (error) {
    console.error('Failed to open test panel:', error);
    showNotification(t('popup_notify_testPanelFailedDetail', [error.message]), 'error');
  }
}

// ============================================================================
// Utility Functions
// ============================================================================

function getTimeRemaining(timestamp) {
  const now = Date.now();
  const diff = timestamp - now;

  if (diff <= 0) return t('popup_time_now');

  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) return tPlural('common_days', days);
  if (hours > 0) return tPlural('common_hours', hours);
  return tPlural('common_minutes', minutes);
}

/** `action` is a button in it, such as { label: "Undo", onClick } */
function showNotification(message, type = 'info', action = null) {
  // Remove existing notifications
  const existing = document.querySelector('.notification');
  if (existing) {
    existing.remove();
  }
  
  // Create new notification
  const notification = document.createElement('div');
  notification.className = `notification ${type}`;
  notification.textContent = message;
  
  if (action) {
    const button = document.createElement('button');
    button.className = 'notification-action';
    button.textContent = action.label;
    button.addEventListener('click', () => {
      notification.remove();
      action.onClick();
    }, { once: true });
    notification.append(button);
  }

  document.body.appendChild(notification);
  
  // Remove after 3 seconds, or when a long text could be read, or a button could be used
  setTimeout(() => {
    notification.remove();
  }, Math.max(action ? 10000 : 3000, message.length * 60));
}

// Expose globally for FAB component
window.showNotification = showNotification;

// ============================================================================
// Error Handling
// ============================================================================

window.addEventListener('error', (event) => {
  console.error('Popup error:', event.error);
  showNotification(t('popup_notify_genericError'), 'error');
});

// Background Service Worker for TabTaskTick
// Integrated with new Rules Engine 2.0 (engine.js + scheduler.js)

// Import V2 engine (V1 removed in Phase 7.2)
import * as engine from './lib/engine.v2.services.js';

import { createScheduler, isImmediateRule } from './lib/scheduler.js';
import * as SnoozeService from './services/execution/SnoozeService.js';
import * as WindowService from './services/execution/WindowService.js';
import * as ExportImportService from './services/ExportImportService.js';
import { groupTabs } from './services/execution/groupTabs.js';
import { getTabStatistics, extractDomain, getDuplicateKey } from './services/selection/selectTabs.js';
import { isGrouped } from './services/selection/ruleConditions.js';
import { getDefaultFlags, withDefaultFlags } from './services/selection/ruleProtection.js';
import { measureTabLimit } from './services/selection/tabLimit.js';
import { getCategoriesForDomain } from './lib/domain-categories.js';
import { RULES_VERSION, updateOldRules } from './lib/migrate-rules.js';
import { closesTabs } from './lib/action-validator.js';

// Phase 8.3: Import snooze operation services for proper message routing
import { detectSnoozeOperations } from './services/selection/detectSnoozeOperations.js';
import { executeSnoozeOperations } from './services/execution/executeSnoozeOperations.js';
import { formatLeftOpen } from './services/utils/snoozeFormatters.js';

// Phase 8.4: Import ScheduledExportService for automatic backups
import * as ScheduledExportService from './services/execution/ScheduledExportService.js';
import * as ClearDataService from './services/execution/ClearDataService.js';
import * as ClosedTabsService from './services/execution/ClosedTabsService.js';
import * as UndoService from './services/execution/UndoService.js';
import * as RuleResultsService from './services/execution/RuleResultsService.js';
import * as TabHistoryService from './services/execution/TabHistoryService.js';

// Import activity formatter for detailed rule execution messages
import { t, tPlural } from './services/utils/i18n.js';
import { getHealthReport, getSuggestedRule, getTemplatePreviews } from './services/selection/healthReport.js';
import { getSavableUrl } from './services/utils/collectionWindow.js';
import { formatActionCounts, formatRuleActivityMessage } from './services/utils/activityFormatter.js';

// Import listener utilities for safe async pattern
import { safeAsyncListener } from './services/utils/listeners.js';
import { createSerialQueue } from './services/utils/serialQueue.js';
import { isSameValue } from './services/utils/sameValue.js';

// TabTaskTick Phase 2.6: Import services for message handlers
import * as CollectionService from './services/execution/CollectionService.js';
import * as FolderService from './services/execution/FolderService.js';
import * as TabService from './services/execution/TabService.js';
import { deduplicate } from './services/execution/DeduplicationOrchestrator.js';
import * as TabActionsService from './services/execution/TabActionsService.js';
import * as TabTimeService from './services/execution/TabTimeService.js';
import * as TaskService from './services/execution/TaskService.js';
import { selectCollections } from './services/selection/selectCollections.js';
import { selectTasks } from './services/selection/selectTasks.js';

// TabTaskTick Phase 6: Import orchestration services
import * as CaptureWindowService from './services/execution/CaptureWindowService.js';
import * as RestoreCollectionService from './services/execution/RestoreCollectionService.js';
import * as TaskExecutionService from './services/execution/TaskExecutionService.js';

// TabTaskTick Phase 9: Import collection import/export services
import * as CollectionExportService from './services/execution/CollectionExportService.js';
import * as CollectionImportService from './services/execution/CollectionImportService.js';

import { initialize as initializeDB } from './services/utils/db.js';
import { isBeingClosed } from './services/utils/closingTabs.js';
import {
  getCollection,
  getCompleteCollection,
  getFoldersByCollection,
  getTab,
  getTabsByFolder,
  getAllTabs,
  getTask,
  deleteOrphanedCollectionData
} from './services/utils/storage-queries.js';

// TabTaskTick Phase 8: Import ProgressiveSyncService for real-time collection sync
import * as ProgressiveSyncService from './services/execution/ProgressiveSyncService.js';
import * as ReviewPromptService from './services/execution/ReviewPromptService.js';

// Console log level filtering (reference swap approach - preserves caller info)
import { initConsoleCapture, startRecording, getRecordedLogs, clearRecordedLogs } from './services/utils/console-capture.js';
startRecording({ keep: true }); // For problems that are hard to diagnose
initConsoleCapture();

console.log('Background service worker loaded with Rules Engine V2');

// Get the engine's functions (V2 only)
function getEngine() {
  return {
    runRules: engine.runRules,
    previewRule: engine.previewRule,
    executeActions: engine.executeActions
  };
}

/**
 * Build context for engine execution
 * Uses SelectionService's buildRuleContext logic for consistency
 * @param {Array} tabs - Array of tabs
 * @param {Array} windows - Array of windows
 * @returns {Object} Context object with tabs, windows, chrome, and idx
 */
function buildContextForEngine(tabs, windows) {
  const byDomain = {};
  const byDupeKey = {};
  const byCategory = {};

  // Enhance tabs with derived fields and build indices
  for (const tab of tabs) {
    tab.domain = tab.domain || extractDomain(tab.url);
    tab.dupeKey = tab.dupeKey || getDuplicateKey(tab);

    // Get categories for this domain
    const categories = getCategoriesForDomain(tab.domain);
    tab.category = categories.length > 0 ? categories[0] : 'unknown';
    tab.categories = categories.length > 0 ? categories : ['unknown'];

    // A tab is at least as old as its last use, if it is not known when it was opened
    if (tab.createdAt) {
      tab.age = Date.now() - tab.createdAt;
    } else if (tab.lastAccessed) {
      tab.age = Date.now() - tab.lastAccessed;
    }

    if (tab.quietSince) {
      tab.last_sound = tab.audible ? 0 : Math.max(0, Date.now() - tab.quietSince);
    }

    // Add to indices
    (byDomain[tab.domain] ||= []).push(tab);
    if (tab.dupeKey) (byDupeKey[tab.dupeKey] ||= []).push(tab);
    (byCategory[tab.category] ||= []).push(tab);
  }

  return {
    tabs,
    windows,
    chrome,
    idx: { byDomain, byDupeKey, byCategory }
  };
}

// ============================================================================
// State Management
// ============================================================================

/** What is known before anything has been loaded, and again after all data was deleted */
function createInitialState() {
  return {
    rules: [],
    tabGroups: new Map(),
    activityLog: [], // Track recent activities
    testEngine: 'v1', // Track which engine to use for tests
    settings: {
      theme: 'system', // Or 'light' or 'dark' (see lib/theme.js)
      // Safe defaults for the buttons, and for new rules (see ruleProtection.js)
      skipPinnedByDefault: true,
      keepGroupsByDefault: true,
      autoCloseEnabled: true,
      autoGroupEnabled: true,
      duplicateDetection: true,
      maxTabsWarning: 100,
      defaultSnoozeMinutes: 120,
      memoryThreshold: 80, // percentage
    },
    statistics: {
      tabsClosed: 0,
      tabsSnoozed: 0,
      tabsGrouped: 0,
      duplicatesRemoved: 0,
    }
  };
}

const state = createInitialState();

// ============================================================================
// Rules Engine 2.0 Integration
// ============================================================================

// Scheduler trigger handler
async function onSchedulerTrigger(trigger) {
  console.log('Rule trigger fired:', trigger);

  // The service worker may have just restarted
  await ensureStateLoaded();

  const isOnce = trigger.type === 'once';
  const rule = state.rules.find(r => r.id === trigger.ruleId);
  // The scheduler has already used up the time of a "once" rule, so it runs even if a save has
  // switched it off since
  if (!rule || (!rule.enabled && !isOnce)) {
    console.warn(`Rule not found or disabled for trigger: ${trigger.ruleId}`);
    return;
  }

  // Check if we're in test mode
  const { testModeActive } = await chrome.storage.local.get('testModeActive');
  await executeRule(rule.id, trigger.type, testModeActive || false);

  if (isOnce) await syncRuleSchedules(); // It has done its work: switches it off
}

// Create scheduler instance
const scheduler = createScheduler({ chrome, onTrigger: onSchedulerTrigger });

const ruleChanges = createSerialQueue();

/**
 * Change the rules: store them and bring their schedules in line.
 * Changes are made one at a time, each on the result of the one before.
 *
 * @param {function(Array): Array} change - Gets the current rules and returns the new ones.
 *   Must not modify the current ones: the scheduler compares both to see what was switched on.
 * @param {object} [options]
 * @param {boolean} [options.runStarted=true] - Whether rules that this switches on may run right
 *   away. If not, a repeat rule first runs after its interval.
 * @returns {Promise<string[]>} IDs of "once" rules that were left off because their time has passed
 */
function changeRules(change, { runStarted = true } = {}) {
  return ruleChanges(async () => {
    await ensureStateLoaded();
    const previousRules = state.rules;
    let rules = change(previousRules);
    if (rules !== previousRules) await saveRules(rules);

    const used = await scheduler.syncRules(rules, runStarted ? previousRules : rules);
    if (used.length > 0) {
      rules = rules.map(rule => (used.includes(rule.id) ? { ...rule, enabled: false } : rule));
      await saveRules(rules);
    }
    return used;
  });
}

async function saveRules(rules) {
  // The mark is only about rules that are still off
  state.rules = rules.map(({ switchedOffByUpdate, ...rule }) => (
    switchedOffByUpdate && !rule.enabled ? { ...rule, switchedOffByUpdate } : rule
  ));
  await chrome.storage.local.set({ rules: state.rules, rulesVersion: RULES_VERSION });
}

/** Rebuild the schedules from the rules as they are, without starting anything new */
function syncRuleSchedules() {
  return changeRules(rules => rules, { runStarted: false });
}

/** Delete everything that is stored, and go on as if the extension had just been installed */
async function clearAllData() {
  await changeRules(() => []); // Also ends all schedules
  await ClearDataService.clearAllData();
  Object.assign(state, createInitialState());
  clearRecordedLogs();
}

/** Set everything on the options page back to how it was when the extension was installed */
async function resetSettings() {
  await ensureStateLoaded();
  state.settings = createInitialState().settings;
  await chrome.storage.local.set({ settings: state.settings });
  await chrome.storage.local.remove(['developerMode', 'developerLogLevel']);
  await ReviewPromptService.setForceShow(false); // Only available in developer mode
}

/** Read the rules again, in case a page has written them to storage itself */
function reloadRules() {
  return ruleChanges(loadRules);
}

// ============================================================================
// Activity Tracking
// ============================================================================

/** Never fails: what it notes has been done, whether it can be noted or not */
async function logActivity(action, details, source = 'manual') {
  const activity = {
    id: Date.now(),
    action,
    details,
    source, // 'manual', 'auto', 'rule'
    timestamp: Date.now(),
    icon: getActivityIcon(action),
    color: getActivityColor(action)
  };
  
  try {
    await ensureStateLoaded(); // Otherwise this would replace the stored activities
    state.activityLog = [activity, ...state.activityLog].slice(0, 50); // The latest first
    await chrome.storage.local.set({ activityLog: state.activityLog });
  } catch (error) {
    console.error('Failed to store an activity:', error);
  }
}

function getActivityIcon(action) {
  const icons = {
    close: '🗑️',
    reopen: '↩️',
    undo: '↩️',
    snooze: '⏰',
    group: '📁',
    bookmark: '🔖',
    rule: '⚡',
    import: '📥',
    export: '📤',
    suspend: '💤'
  };
  return icons[action] || '📌';
}

function getActivityColor(action) {
  const colors = {
    close: '#dc3545',
    reopen: '#198754',
    undo: '#198754',
    snooze: '#fd7e14',
    group: '#0d6efd',
    bookmark: '#198754',
    rule: '#6f42c1',
    import: '#20c997',
    export: '#0dcaf0',
    suspend: '#6c757d'
  };
  return colors[action] || '#6c757d';
}

async function loadActivityLog() {
  const { activityLog } = await chrome.storage.local.get('activityLog');
  if (activityLog) {
    state.activityLog = activityLog;
  }
}

// ============================================================================
// Extension Lifecycle
// ============================================================================

chrome.runtime.onInstalled.addListener(safeAsyncListener(async (details) => {
  if (details?.reason === 'install') {
    // Seed via the service so the storage key/shape stay a single source of truth.
    const isNewUser = await ReviewPromptService.seedInstall();
    // The overview says what the extension can do for the tabs that are open now
    if (isNewUser) await chrome.tabs.create({ url: chrome.runtime.getURL('dashboard/dashboard.html') });
  }
  console.log('TabTaskTick installed');
  await loadDomainCategories();
  await initializeExtension();
  // SnoozeService and ScheduledExportService load on every worker start (see Startup)
  await initializeDB(); // TabTaskTick Phase 2.6: Initialize IndexedDB
  await deleteOrphanedCollectionData(); // Left behind by collections deleted in earlier versions
  await TaskService.normalizeDueDates(); // Stored in several ways by earlier versions
  await ProgressiveSyncService.connectRestoredWindows(); // Before the next step closes collections without a window
  await WindowService.rebuildCollectionCache(); // TabTaskTick Phase 2.6: Rebuild collection cache
  await ProgressiveSyncService.initialize(); // Phase 8: Initialize progressive collection sync
  await setupContextMenus();
  await loadSettings();
  await loadStatistics();
  await reloadRules();
  // Rule schedules are rebuilt on every worker start (see Startup)
}));

chrome.runtime.onStartup.addListener(safeAsyncListener(async () => {
  await loadDomainCategories();
  await setupContextMenus(); // Ensure context menus are set up on startup
  await loadSettings();
  await reloadRules();
  // SnoozeService and ScheduledExportService load on every worker start (see Startup)
  await initializeDB(); // TabTaskTick Phase 2.6: Initialize IndexedDB
  await ProgressiveSyncService.connectRestoredWindows(); // Before the next step closes collections without a window
  await WindowService.rebuildCollectionCache(); // TabTaskTick Phase 2.6: Rebuild collection cache
  await ProgressiveSyncService.initialize(); // Phase 8: Initialize progressive collection sync
  // Rule schedules are rebuilt on every worker start (see Startup)
  await startMonitoring();
}));

async function initializeExtension() {
  // Initialize settings
  const { settings } = await chrome.storage.local.get('settings');
  if (settings) {
    state.settings = { ...state.settings, ...settings };
  }
}

// ============================================================================
// Rules Engine 2.0 Implementation
// ============================================================================

/**
 * Loads the rules, and brings those of an older version up to date. That happens here, and not in
 * onInstalled, because the alarm of a rule may start the service worker first after an update.
 */
async function loadRules() {
  const { rules = [], rulesVersion, settings = {} } = await chrome.storage.local.get(['rules', 'rulesVersion', 'settings']);
  state.rules = updateOldRules(rules, rulesVersion, getDefaultFlags(settings));
  if (state.rules === rules) return;

  const switchedOff = state.rules.filter(rule => rule.switchedOffByUpdate).length;
  try {
    await saveRules(state.rules);
    if (switchedOff > 0) notifyAboutSwitchedOffRules(switchedOff);
  } catch (error) {
    // The updated rules are used anyway, and saved with the next change or start
    console.error('Failed to save the updated rules:', error);
  }
}

async function loadSettings() {
  const { settings, activeEngine } = await chrome.storage.local.get(['settings', 'activeEngine']);
  if (settings) {
    state.settings = { ...state.settings, ...settings };
  }
  // Load the active engine preference
  if (activeEngine) {
    state.testEngine = activeEngine;
    console.log(`Loaded engine preference: ${activeEngine}`);
  }
}

let stateLoad = null;

/**
 * Loads rules, settings, statistics and the activity log once per service worker lifetime.
 * An event can wake the worker and run its handler before the startup load has finished:
 * await this before exporting `state` or merging into it.
 */
function ensureStateLoaded() {
  if (!stateLoad) {
    stateLoad = Promise.all([loadRules(), loadSettings(), loadStatistics(), loadActivityLog()]).catch(error => {
      stateLoad = null; // Let the next caller retry
      throw error;
    });
  }
  return stateLoad;
}

/**
 * Provides the data ScheduledExportService needs from the background to create a backup.
 */
async function getExportContext() {
  await ensureStateLoaded();
  return { state };
}

/**
 * Load statistics from storage (persisted across service worker restarts)
 */
async function loadStatistics() {
  const { statistics } = await chrome.storage.local.get('statistics');
  if (statistics) {
    state.statistics = { ...state.statistics, ...statistics };
    console.log('Loaded statistics:', state.statistics);
  }
}

// Rules run one at a time, each on a fresh list of tabs. Two rules working from the same list can
// each close a different copy of a page and leave none. A page that asks "Leave site?" keeps its
// rule waiting until the user answers, so the next rule does not wait forever.
const ruleRuns = createSerialQueue({ maxWaitMs: 10000 });

let rulesRunning = 0;

/** Lets the rules engine change tabs. Moves that it makes start no other rules */
async function applyRules(rules, context, options) {
  rulesRunning++;
  try {
    return await getEngine().runRules(rules, context, { ...options, dryRun: false });
  } finally {
    rulesRunning--;
  }
}

const byPriority = (a, b) => (a.priority || 999) - (b.priority || 999);

/**
 * The open tabs and windows as the engine needs them
 *
 * @param {boolean} [spareReopened=false] - Leave out tabs that were closed and the user has opened again
 */
async function getRuleContext(spareReopened = false) {
  const [allTabs, windows] = await Promise.all([chrome.tabs.query({}), chrome.windows.getAll()]);
  const openTabs = allTabs.filter(tab => !isBeingClosed(tab));
  const tabs = spareReopened ? await ClosedTabsService.withoutReopenedTabs(openTabs) : openTabs;
  return { ...buildContextForEngine(await TabTimeService.addTabTimes(tabs), windows), openTabs };
}

/**
 * What the list of closed tabs says about tabs that are closed from now on. Test Mode leaves no traces there
 *
 * @param {'rule'|'duplicates'|'user'|'report'} type - 'report': a rule that is not stored, run once from
 *   the health report
 * @param {Object} [rule]
 * @returns {Promise<Object|undefined>} `closedBy`, as for ClosedTabsService.expectClosing
 */
async function getClosedBy(type, rule) {
  const { testModeActive } = await chrome.storage.local.get('testModeActive');
  if (testModeActive) return undefined;
  return { type, time: Date.now(), ...(rule && { ruleId: rule.id, ruleName: rule.name }) };
}

// Execute rules using the new engine
async function executeRule(ruleId, triggerType = 'manual', testMode = false) {
  await ensureStateLoaded();
  const rule = state.rules.find(r => r.id === ruleId || r.id === String(ruleId) || r.name === ruleId);
  if (!rule) {
    console.error('executeRule - Rule not found:', ruleId);
    console.error('Available rules:', state.rules.map(r => ({ id: r.id, name: r.name, enabled: r.enabled })));
    return { success: false, error: 'Rule not found' };
  }

  // For automatic triggers, check if rule is enabled ("once" rules: see onSchedulerTrigger)
  // For manual execution (test button, run button), allow executing disabled rules
  if (triggerType !== 'manual' && triggerType !== 'once' && !rule.enabled) {
    console.log(`Skipping disabled rule for automatic trigger: ${rule.name}`);
    return { success: false, error: 'Rule is disabled' };
  }
  
  console.log(`Executing rule: ${rule.name} (${triggerType})${testMode ? ' [TEST MODE]' : ''}`);
  console.log('Rule actions:', JSON.stringify(rule.then || rule.actions));
  
  // Track test mode executions
  if (testMode) {
    if (!state.testRuleExecutions) {
      state.testRuleExecutions = new Map();
    }
    // Track by both ID and name for flexibility
    const executions = state.testRuleExecutions.get(rule.id) || [];
    executions.push({
      timestamp: Date.now(),
      triggerType
    });
    state.testRuleExecutions.set(rule.id, executions);
    // Also track by name
    state.testRuleExecutions.set(rule.name, executions);
  }

  const result = await ruleRuns(() => runRuleNow(rule, triggerType, testMode));
  return { ...result, actions: undefined, closedAt: undefined }; // Not for pages
}

/**
 * Runs a rule on the tabs that are open now. Call it through ruleRuns().
 *
 * @returns {Promise<Object>} What pages are told, and also `actions` (as from the rules engine) and
 *   `closedAt` (under which the tabs that were closed are on the list of closed tabs)
 */
async function runRuleNow(rule, triggerType, testMode) {
  try {
    console.log(`Using engine: ${state.testEngine} for rule execution`);

    const context = await getRuleContext(triggerType !== 'manual' && closesTabs(rule));
    const isBelowLimit = Boolean(rule.tabLimit) && measureTabLimit(rule, context.openTabs).tooMany === 0;

    console.log('Running rule with dryRun=false');

    // Track performance for test mode
    const startTime = performance.now();

    // Run the single rule
    // The checks whether it may run have been made: disabled rules can be run by hand
    const closedBy = await getClosedBy(rule.id ? 'rule' : 'report', rule);
    const results = await applyRules([rule], context, { closedBy, forceExecution: true });

    const executionTime = performance.now() - startTime;
    console.log('runRules results:', JSON.stringify(results, null, 2));
    
    // Update test metrics
    if (testMode) {
      if (!state.testMetrics) {
        state.testMetrics = { totalExecutions: 0, totalTime: 0, avgExecutionTime: 0 };
      }
      state.testMetrics.totalExecutions++;
      state.testMetrics.totalTime += executionTime;
      state.testMetrics.avgExecutionTime = state.testMetrics.totalTime / state.testMetrics.totalExecutions;
      
      // Track performance metrics for assertions
      if (!state.performanceMetrics) {
        state.performanceMetrics = {};
      }
      state.performanceMetrics[rule.name] = executionTime;
    }
    
    // Log activity only when there are actual actions (skip no-ops to reduce log noise)
    if (results.totalActions > 0) {
      const activityMessage = formatRuleActivityMessage(rule.name, results, triggerType);
      logActivity('rule', activityMessage, triggerType === 'manual' ? 'manual' : 'auto');
    }

    // Extract detailed action counts for frontend
    const actionCounts = countActions(results.rules[0]?.actions ?? []);
    let totalActions = 0;

    if (results.rules.length > 0) {
      const ruleResult = results.rules[0];
      for (const action of ruleResult.actions) {
        if (action.success) {
          totalActions++;

          // Update statistics
          switch (action.action) {
          case 'close':
            state.statistics.tabsClosed++;
            break;
          case 'snooze':
            state.statistics.tabsSnoozed++;
            await TabHistoryService.addToHistory('snoozed');
            break;
          case 'group':
            state.statistics.tabsGrouped++;
            await TabHistoryService.addToHistory('grouped');
            break;
          }
        }
      }

      // Save statistics
      await chrome.storage.local.set({ statistics: state.statistics });
    }
    if (rule.id && closedBy) await RuleResultsService.addResults(rule, actionCounts); // Not in Test Mode

    return {
      success: true,
      actions: results.rules[0]?.actions ?? [],
      closedAt: closedBy?.time,
      matchCount: results.totalMatches,
      actionCount: totalActions,
      actionCounts: actionCounts,
      isBelowLimit, // Nothing to do because of the tab limit of the rule
      errors: results.errors
    };
    
  } catch (error) {
    console.error('Error executing rule:', error);
    return { success: false, error: error.message };
  }
}

/** How many tabs were changed, by action, such as { close: 3 } */
function countActions(actions) {
  const counts = {};
  for (const { action, type, success } of actions) {
    if (success) counts[action || type] = (counts[action || type] ?? 0) + 1;
  }
  return counts;
}

/**
 * Says what a rule would do now, using the new engine
 * @param {Object|undefined} rule - A stored rule, or one that is still being edited
 */
async function previewRule(rule) {
  if (!rule) return { error: 'Rule not found' };

  try {
    const { previewRule: previewRuleEngine } = getEngine();
    console.log(`Using engine: ${state.testEngine} for preview`);

    const context = await getRuleContext();

    // Use engine's preview function
    const preview = await previewRuleEngine(rule, context);
    
    // Transform to match frontend expectations
    const result = {
      success: true,
      affectedCount: preview.totalMatches,
      affectedTabs: preview.matches,
      unchangedCount: preview.unchangedMatches, // They match, but the rule has nothing to do for them
      rule: preview.rule
    };
    if (rule.tabLimit) {
      const { tabs, windows, windowsOver, tooMany } = measureTabLimit(rule, context.openTabs);
      result.tabLimit = { tabs, windows, windowsOver, tooMany };
    }

    return result;
    
  } catch (error) {
    console.error('Error previewing rule:', error);
    return { error: error.message };
  }
}

// Get statistics for popup and dashboard
async function getStatistics() {
  // Use service for statistics calculation (services-first architecture)
  await ensureStateLoaded();
  const stats = await getTabStatistics({ protectPinned: state.settings.skipPinnedByDefault });

  // Add snoozed tabs count from the SnoozeService
  const snoozedTabs = await SnoozeService.getSnoozedTabs();
  stats.snoozedTabs = snoozedTabs.length;

  // Add activity statistics from background state
  stats.statistics = state.statistics;

  return stats;
}

/**
 * Frees the memory of tabs that were not used for a while: "Suspend Inactive" in the popup. Active and
 * playing tabs, and those that are suspended already, are left out by the SuspensionService
 *
 * @param {number} windowId - The window of the user
 * @returns {Promise<number>} How many tabs were suspended
 */
async function suspendInactiveTabs(windowId) {
  const context = await getRuleContext();
  context.tabs = context.tabs.filter(tab => tab.windowId === windowId);
  const { totalActions } = await getEngine().runRules([{
    id: 'temp-suspend-inactive',
    name: 'Suspend Inactive Tabs',
    enabled: true,
    when: {
      all: [
        { subject: 'last_access', operator: 'gt', value: '1h' }, // The texts of the popup say "an hour"
        { subject: 'pinned', operator: 'is', value: false }
      ]
    },
    then: [{ action: 'suspend' }]
  }], context);
  return totalActions || 0;
}

// Get tab info for the current window
async function getTabInfo() {
  const tabs = await chrome.tabs.query({ currentWindow: true });
  const groups = await chrome.tabGroups.query({ windowId: chrome.windows.WINDOW_ID_CURRENT });
  
  return {
    tabs: tabs.map(tab => ({
      id: tab.id,
      title: tab.title,
      url: tab.url,
      favicon: tab.favIconUrl,
      pinned: tab.pinned,
      groupId: tab.groupId,
      active: tab.active,
      audible: tab.audible
    })),
    groups: groups.map(group => ({
      id: group.id,
      title: group.title,
      color: group.color,
      collapsed: group.collapsed
    }))
  };
}

// Execute all enabled rules, in the order of the list on the dashboard
async function executeAllRules() {
  await ensureStateLoaded();
  const enabledRules = state.rules.filter(r => r.enabled).sort(byPriority);

  try {
    console.log(`Using engine: ${state.testEngine} for executing all rules`);

    const totals = { matches: 0, actions: 0, errors: [] };
    await ruleRuns(async () => {
      for (const rule of enabledRules) {
        const closedBy = await getClosedBy('rule', rule);
        const results = await applyRules([rule], await getRuleContext(), { closedBy });
        if (closedBy) await RuleResultsService.addResults(rule, countActions(results.rules[0]?.actions ?? []));
        totals.matches += results.totalMatches;
        totals.actions += results.totalActions;
        totals.errors.push(...results.errors);
      }
    });

    // Log activity
    if (totals.actions > 0) {
      logActivity(
        'rule',
        tPlural('activity_allRulesRun', totals.actions),
        'manual'
      );
    }

    return {
      success: true,
      rulesExecuted: enabledRules.length,
      totalMatches: totals.matches,
      totalActions: totals.actions,
      errors: totals.errors
    };

  } catch (error) {
    console.error('Error executing all rules:', error);
    return { success: false, error: error.message };
  }
}

// ============================================================================
// Tab Event Handling for Immediate Triggers
// ============================================================================

// Handle tab creation for immediate triggers
chrome.tabs.onCreated.addListener(safeAsyncListener(async tab => {
  await Promise.all([TabHistoryService.addOpenedTab(tab), checkImmediateTriggers()]);
}));

// Handle tab updates
chrome.tabs.onUpdated.addListener(safeAsyncListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete') {
    await checkImmediateTriggers();
  }
}));

// Handle a tab that was moved to another window: Chrome does not report it as created or updated.
// Not if a rule has moved it. Two rules that want the same tab in different windows would take turns forever
chrome.tabs.onAttached.addListener(safeAsyncListener(async () => {
  if (rulesRunning === 0) await checkImmediateTriggers();
}));

// Handle tab removal
chrome.tabs.onRemoved.addListener(safeAsyncListener(async (tabId, removeInfo) => {
  await TabHistoryService.addClosedTab(removeInfo);
}));

// ============================================================================
// Window Event Handling for Collection Binding (TabTaskTick Phase 2.7)
// ============================================================================

// ProgressiveSyncService also listens for this, and closes the collection of the window. Do not do
// that here as well: it stores with it that the window was open until then, for the next start of
// Chrome. This is for Test Mode, which checks that the event arrives
chrome.windows.onRemoved.addListener(safeAsyncListener(async (windowId) => {
  await chrome.storage.local.set({ lastWindowRemovedEvent: { windowId, timestamp: Date.now() } });
}));

// Optional: Track window focus for collection activity
chrome.windows.onFocusChanged.addListener(safeAsyncListener(async (windowId) => {
  // Skip WINDOW_ID_NONE (-1) which indicates no window has focus
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;

  try {
    // Query database directly to find any collection bound to this window
    const allCollections = await selectCollections({});
    const boundCollection = allCollections.find(c => c.windowId === windowId && c.isActive === true);

    if (boundCollection) {
      // Every update sets the lastAccessed timestamp
      await CollectionService.updateCollection(boundCollection.id, {});
    }
  } catch (error) {
    // Focus changes are frequent, only log errors in debug mode
    if (state.settings.debugMode) {
      console.error('Failed to update collection on focus change:', error);
    }
  }
}));

// Check for rules with immediate triggers
async function checkImmediateTriggers() {
  await ensureStateLoaded(); // The tab event may have just started the service worker

  // Check if we're in test mode
  const { testModeActive } = await chrome.storage.local.get('testModeActive');

  const immediateRules = state.rules.filter(r => {
    // Skip non-test rules during test mode
    if (testModeActive && !r.flags?.test) {
      return false;
    }
    // Skip test rules when not in test mode
    if (!testModeActive && r.flags?.test) {
      return false;
    }
    return r.enabled && isImmediateRule(r);
  }).sort(byPriority);

  for (const rule of immediateRules) {
    const { debounce, debounceDuration } = rule.trigger;
    const pauseMs = debounceDuration ? debounceDuration * 1000 : undefined; // Default if not set
    await scheduler.scheduleImmediate(rule.id, debounce === false ? 0 : pauseMs);
  }
}

// ============================================================================
// Rule Management API
// ============================================================================

/**
 * Adds a rule. What it does not say about pinned tabs and groups is taken from the settings and stored
 * with the rule: later changes of the settings do not change what it does.
 *
 * @param {Object} rule
 * @param {Object} [options] - As for changeRules
 */
async function addRule(rule, options) {
  await ensureStateLoaded();
  const newRule = withDefaultFlags({ ...rule, id: rule.id || generateRuleId() }, state.settings);
  const used = await changeRules(rules => [
    ...rules,
    { ...newRule, priority: newRule.priority ?? Math.max(0, ...rules.map(r => r.priority || 0)) + 1 }
  ], options);

  return { success: true, ruleId: newRule.id, timePassed: used.includes(newRule.id) };
}

async function updateRule(ruleId, updates) {
  await ensureStateLoaded();
  if (!state.rules.some(r => r.id === ruleId)) {
    return { success: false, error: 'Rule not found' };
  }

  return patchRules([{ ...updates, id: ruleId }]);
}

/**
 * Change some fields of some rules. The rest stays as it is here, whatever the page that asks has
 * loaded earlier.
 * @param {Array<object>} updates - The new fields of each rule, with its `id`
 */
async function patchRules(updates) {
  const updatesById = new Map(updates.map(update => [update.id, update]));
  const used = await changeRules(rules => rules.map(r => (updatesById.has(r.id) ? { ...r, ...updatesById.get(r.id) } : r)));

  return { success: true, timePassed: used.some(id => updatesById.has(id)) };
}

/**
 * Changes what some rules leave alone
 * @param {string[]} ruleIds
 * @param {'skipPinned'|'keepGroups'} flag - See ruleProtection.js
 * @param {boolean} value
 */
async function setRuleProtection(ruleIds, flag, value) {
  await changeRules(rules => rules.map(rule => (
    ruleIds.includes(rule.id) ? { ...rule, flags: { ...rule.flags, [flag]: value } } : rule
  )));
  return { success: true };
}

async function toggleRule(ruleId) {
  await ensureStateLoaded();
  if (!state.rules.some(r => r.id === ruleId)) {
    return { success: false, error: 'Rule not found' };
  }

  const used = await changeRules(rules => rules.map(r => (r.id === ruleId ? { ...r, enabled: !r.enabled } : r)));

  return { success: true, rule: state.rules.find(r => r.id === ruleId), timePassed: used.includes(ruleId) };
}

async function deleteRule(ruleId) {
  await ensureStateLoaded();
  const rule = state.rules.find(r => r.id === ruleId);
  if (!rule) {
    return { success: false, error: 'Rule not found' };
  }

  await changeRules(rules => rules.filter(r => r.id !== ruleId));

  logActivity('rule', t('activity_ruleDeleted', rule.name), 'manual');

  return { success: true };
}

function generateRuleId() {
  return `rule_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

// ============================================================================
// Health Report
// ============================================================================

/** Key in chrome.storage.local: IDs of the suggestions that the user does not want to see */
const HIDDEN_SUGGESTIONS = 'hiddenSuggestions';

/**
 * What there is to tidy up now (see healthReport.js), and what the rules did in the last seven days
 *
 * @param {Object} request
 * @param {number} [request.tabLimit] - The limit that the user has chosen on the page
 */
async function createHealthReport({ tabLimit }) {
  await ensureStateLoaded();
  const [context, { [HIDDEN_SUGGESTIONS]: hidden = [] }, results] = await Promise.all([
    getRuleContext(),
    chrome.storage.local.get(HIDDEN_SUGGESTIONS),
    RuleResultsService.getResults(state.rules)
  ]);
  const report = await getHealthReport({
    tabs: context.tabs,
    rules: state.rules,
    settings: state.settings,
    hidden,
    tabLimit,
    preview: rule => getEngine().previewRule(rule, context)
  });
  return { ...report, results, activeRuleIds: state.rules.filter(rule => rule.enabled).map(rule => rule.id) };
}

/** What each rule template would do now, for the page "Rules Engine" */
async function previewTemplates() {
  await ensureStateLoaded();
  const context = await getRuleContext();
  return getTemplatePreviews({ settings: state.settings, preview: rule => getEngine().previewRule(rule, context) });
}

/** Hides a suggestion, or shows it again */
async function hideSuggestion({ id, hidden }) {
  const { [HIDDEN_SUGGESTIONS]: ids = [] } = await chrome.storage.local.get(HIDDEN_SUGGESTIONS);
  const otherIds = ids.filter(other => other !== id);
  await chrome.storage.local.set({ [HIDDEN_SUGGESTIONS]: hidden ? [...otherIds, id] : otherIds });
  return { success: true };
}

/**
 * Does what a suggestion of the health report says, once or with a rule from now on
 *
 * @param {Object} request
 * @param {string} request.id - ID of the suggestion
 * @param {number} [request.tabLimit] - As for createHealthReport
 * @param {boolean} request.keep - Whether to turn the rule on
 * @returns {Promise<Object>} What was done, as `actionCounts`; `undoId` for undo(); `closedAt` of the
 *   closed tabs; and the `ruleId`, if the rule is on now
 */
async function runSuggestion({ id, tabLimit, keep }) {
  await ensureStateLoaded();
  return ruleRuns(async () => {
    const suggested = getSuggestedRule(id, { rules: state.rules, settings: state.settings, tabLimit });
    if (!suggested) return { success: false, error: t('dashboard_health_isOn') };

    const before = await UndoService.takeSnapshot();
    const turnedOn = keep ? await turnOnSuggestedRule(suggested) : null;
    const rule = turnedOn?.rule ?? { ...suggested.rule, id: undefined }; // Without an ID it does not count as the rule of the user

    const { actions, ...result } = await runRuleNow(rule, 'manual', false);
    if (!result.success) {
      if (turnedOn) await turnOffSuggestedRule(turnedOn);
      return result;
    }

    const getTabIds = type => new Set(actions.filter(({ action, success }) => success && action === type).map(({ tabId }) => tabId));
    const snoozedIds = getTabIds('snooze');
    const undoId = await UndoService.remember(before, {
      groupedTabIds: [...getTabIds('group')],
      snoozedTabs: snoozedIds.size > 0 ? (await SnoozeService.getSnoozedTabs()).filter(tab => snoozedIds.has(tab.originalTabId)) : [],
      closedAt: result.closedAt,
      data: { name: rule.name, turnedOn: turnedOn && { ...turnedOn, counts: result.actionCounts } }
    });
    return { ...result, undoId, ruleId: rule.id };
  });
}

/**
 * Stores the rule of a suggestion, or switches it on. Its first run is up to the caller
 *
 * @returns {Promise<{rule: Object, previous: Object|null}>} As it is stored now, and as it was before
 */
async function turnOnSuggestedRule({ rule, isStored }) {
  const previous = isStored ? state.rules.find(({ id }) => id === rule.id) : null;
  let ruleId = rule.id;
  if (isStored) await changeRules(rules => rules.map(other => (other.id === ruleId ? rule : other)), { runStarted: false });
  else ({ ruleId } = await addRule({ ...rule, createdAt: Date.now() }, { runStarted: false }));
  return { rule: state.rules.find(({ id }) => id === ruleId), previous };
}

/** Takes back turnOnSuggestedRule(). A rule that the user has changed since then is only switched off */
async function turnOffSuggestedRule({ rule, previous }) {
  await changeRules(rules => rules.flatMap(current => {
    if (current.id !== rule.id) return [current];
    if (!isSameValue(current, rule)) return [{ ...current, enabled: false }];
    return previous ? [previous] : [];
  }));
}

/**
 * Takes back grouping by domain, or a suggestion of the health report. If a rule was turned on with it,
 * that is turned off first: otherwise it could do the same again
 *
 * @param {string[]} undoIds - From groupTabsByDomain() or runSuggestion(), the oldest first
 */
async function undo(undoIds) {
  await ensureStateLoaded();
  return ruleRuns(async () => {
    const total = { reopened: 0, woken: 0, ungrouped: 0, failed: 0 };
    for (const undoId of [...undoIds].reverse()) {
      const data = await UndoService.getUndoData(undoId);
      if (!data) return { success: false, error: t('undo_tooLate') };
      if (data.turnedOn) {
        await turnOffSuggestedRule(data.turnedOn);
        await RuleResultsService.removeResults(data.turnedOn.rule.id, data.turnedOn.counts);
      }

      const result = await UndoService.undo(undoId);
      for (const key of Object.keys(total)) total[key] += result[key];
      logActivity('undo', t('activity_undone', data.name), 'manual');
    }
    return { success: true, ...total };
  });
}

// ============================================================================
// Domain Categories
// ============================================================================

// Domain categories now handled by engine.js

async function loadDomainCategories() {
  // This is now handled by engine.js using domain-categories.js
  // Keeping this function for compatibility
}

// ============================================================================
// Action Helper - Routes all actions through engine for consistency
// ============================================================================

/**
 * Run an action on tabs that the user picked, pinned ones included, in the same way as rules do
 * @param {string} action - The action type (close, group, move, etc.)
 * @param {number[]} tabIds - Tabs to act on
 * @param {object} params - Action-specific parameters
 * @returns {Promise<{success: boolean, count: number, failed: number, error?: string, details?: object}>}
 *   How many tabs were changed, how many could not be, and the reason if there were none at all
 */
async function runActionOnTabs(action, tabIds, params = {}) {
  const tabs = (await chrome.tabs.query({})).filter(tab => tabIds.includes(tab.id));
  const closedBy = action === 'close' ? await getClosedBy('user') : undefined;
  const results = await getEngine().executeActions([{ action, ...params }], tabs, { chrome, closedBy });

  const failures = results.filter(result => !result.success);
  const count = results.length - failures.length;
  if (count > 0) {
    logActivity(action, formatActionCounts({ [action]: count }), 'manual');
  }

  return {
    success: count > 0 || failures.length === 0,
    count,
    failed: failures.length,
    ...(count === 0 && failures.length > 0 && { error: failures[0].error || 'Unknown error' }),
    details: results.find(result => result.success)?.details
  };
}

// ============================================================================
// Message Handler
// ============================================================================

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  // Handle async operations
  (async () => {
    try {
      switch (request.action) {
      // Tab operations
      case 'getTabs':
        const tabs = await chrome.tabs.query({});
        const windows = await chrome.windows.getAll();

        // Add the category to tabs
        const enhancedTabs = tabs.map(tab => {
          const domain = extractDomain(tab.url);
          const categories = getCategoriesForDomain(domain);
          const category = categories.length > 0 ? categories[0] : 'unknown';
          return {
            ...tab,
            category
          };
        });

        sendResponse({ tabs: enhancedTabs, windows });
        break;
          
      case 'getTabTimeData':
        const timeData = {};
        for (const [tabId, created] of await TabTimeService.getCreationTimes()) {
          timeData[tabId] = { created };
        }
        sendResponse({ timeData });
        break;
          
        // Rule operations
      case 'getRules':
        // Always reload rules from storage to ensure we have the latest
        await reloadRules();
        const rulesToSend = state.rules || [];
        sendResponse(rulesToSend);
        break;
          
      case 'addRule':
        const addResult = await addRule(request.rule);
        sendResponse(addResult);
        break;
          
      case 'updateRule':
        const updateResult = await updateRule(request.ruleId, request.updates);
        sendResponse(updateResult);
        break;

      case 'toggleRule':
        const toggleResult = await toggleRule(request.ruleId);
        sendResponse(toggleResult);
        break;

      case 'patchRules':
        sendResponse(await patchRules(request.updates));
        break;

      case 'setRuleProtection':
        sendResponse(await setRuleProtection(request.ruleIds, request.flag, request.value));
        break;

      case 'updateRules':
        // Replaces all rules
        const usedRules = await changeRules(() => request.rules || []);
        sendResponse({ success: true, rules: state.rules, timePassed: usedRules.length > 0 });
        break;

      case 'deleteRule':
        const deleteResult = await deleteRule(request.ruleId);
        sendResponse(deleteResult);
        break;
          
      case 'previewRule':
        // Ensure rules are loaded before preview
        await reloadRules();
        sendResponse(await previewRule(request.rule ?? state.rules.find(r => r.id === String(request.ruleId))));
        break;
          
      case 'getTemplatePreviews':
        sendResponse(await previewTemplates());
        break;

      case 'getRuleResults':
        await ensureStateLoaded();
        sendResponse(await RuleResultsService.getResults(state.rules));
        break;

      case 'executeRule':
        const execResult = await executeRule(request.ruleId, 'manual', request.testMode);
        sendResponse(execResult);
        break;
          
      case 'executeAllRules':
        const allResult = await executeAllRules();
        sendResponse(allResult);
        break;
          
        // Test Engine Selection
      case 'setTestEngine':
        state.testEngine = request.engine || 'v1';
        console.log(`Test engine switched to: ${state.testEngine}`);
        sendResponse({ success: true, engine: state.testEngine });
        break;

      case 'getTestEngine':
        sendResponse({ engine: state.testEngine });
        break;

        // Activity log
      case 'getActivityLog':
        await ensureStateLoaded(); // This message may have just started the service worker
        sendResponse(state.activityLog);
        break;
          
      case 'clearActivityLog':
        await ensureStateLoaded();
        state.activityLog = [];
        await chrome.storage.local.set({ activityLog: [] });
        sendResponse({ success: true });
        break;
          
        // Settings
      case 'getSettings':
        await ensureStateLoaded();
        sendResponse({ settings: state.settings });
        break;
          
      case 'updateSettings':
        await ensureStateLoaded(); // New settings are merged into the stored ones
        state.settings = { ...state.settings, ...request.settings };
        await chrome.storage.local.set({ settings: state.settings });
        sendResponse({ success: true });
        break;
          
      case 'resetToDefaults':
        await resetSettings();
        sendResponse({ success: true });
        break;

      case 'clearAllData':
        await clearAllData();
        sendResponse({ success: true });
        // Open side panels load their collections and tasks again
        chrome.runtime.sendMessage({ action: 'collection.deleted' }).catch(() => {});
        break;

        // Statistics
      case 'getStatistics':
        const stats = await getStatistics();
        sendResponse(stats);
        break;
          
      case 'getTabInfo':
        const tabInfo = await getTabInfo();
        sendResponse(tabInfo);
        break;

        // Tab operations - all routed through engine for consistency
      case 'closeTabs':
        sendResponse(await runActionOnTabs('close', request.tabIds));
        break;

      case 'focusTab':
        // THIN - delegate to TabActionsService
        const focusTabResult = await TabActionsService.focusTab(request.tabId);
        sendResponse(focusTabResult);
        break;

      case 'focusWindow':
        // THIN - delegate to WindowService
        const focusWindowResult = await WindowService.focusWindow(request.windowId);
        sendResponse(focusWindowResult);
        break;

      case 'closeWindow':
        // THIN - delegate to ProgressiveSyncService, which saves the collection of the window first
        const closeWindowResult = await ProgressiveSyncService.closeWindow(request.windowId, {
          closedBy: await getClosedBy('user')
        });
        sendResponse(closeWindowResult);
        break;

      case 'getAllWindows':
        // Get all windows for display purposes (UI needs window metadata)
        const allWindows = await chrome.windows.getAll();
        sendResponse({ windows: allWindows });
        break;

      case 'getCurrentWindow':
        // Get the current window
        const currentWindow = await chrome.windows.getCurrent();
        sendResponse({ window: currentWindow });
        break;

      case 'groupTabs':
        sendResponse(await runActionOnTabs('group', request.tabIds, {
          name: request.groupName,
          minTabsPerGroup: 1 // The user picked these tabs, so a single one is grouped too
        }));
        break;

      case 'snoozeTabs':
        // Convert minutes to milliseconds for backward compatibility
        const duration = request.minutes ? request.minutes * 60 * 1000 : request.duration;
        const snoozeUntil = Date.now() + duration;
        const { snoozed, leftOpen } = await SnoozeService.snoozeTabs(request.tabIds, snoozeUntil, {
          reason: request.reason,
          restorationMode: request.restorationMode || await getRestorationMode(),
          sourceWindowId: request.sourceWindowId,
          windowSnoozeId: request.windowSnoozeId
        });
        logSnoozed(snoozed.length);
        sendResponse({ success: true, count: snoozed.length, leftOpen });
        break;

      case 'detectSnoozeOperations':
        // Phase 8.3: Smart window detection service
        // UI sends tab IDs, service determines if it's a window snooze or individual tabs
        const detection = await detectSnoozeOperations(request.tabIds);
        sendResponse(detection);
        break;

      case 'executeSnoozeOperations':
        // Phase 8.3: Execute snooze operations (window or tabs)
        // This is the ONE execution path for all snooze operations from UI
        const execOptions = {
          ...request.options,
          // Apply settings for UI operations (convenience defaults)
          // Rules should pass explicit parameters and won't hit this path
          restorationMode: request.options?.restorationMode || await getRestorationMode()
        };
        const snoozeExecResult = await executeSnoozeOperations({
          operations: request.operations,
          snoozeUntil: request.snoozeUntil,
          options: execOptions
        });
        logSnoozed(snoozeExecResult.summary.tabsSnoozed);
        sendResponse(snoozeExecResult);
        break;

      case 'getHealthReport':
        sendResponse(await createHealthReport(request));
        break;

      case 'runSuggestion':
        sendResponse(await runSuggestion(request));
        break;

      case 'hideSuggestion':
        sendResponse(await hideSuggestion(request));
        break;

      case 'undo':
        sendResponse(await undo(request.undoIds));
        break;

      case 'suspendInactiveTabs':
        sendResponse({ suspended: await suspendInactiveTabs(request.windowId) });
        break;

      case 'moveToWindow':
        const moveResult = await runActionOnTabs('move', request.tabIds, {
          windowId: request.targetWindowId,
          reuseWindow: false // The user asked for a new window
        });
        sendResponse({ ...moveResult, windowId: moveResult.details?.windowId });
        break;

      case 'ungroupTabs':
        // Ungroup tabs - direct Chrome API call (not an engine action)
        await chrome.tabs.ungroup(request.tabIds);
        logActivity('ungroup', tPlural('dashboard_groups_ungroupedTabs', request.tabIds.length), 'manual');
        sendResponse({ success: true });
        break;

      case 'closeDuplicates':
        sendResponse(await findAndCloseDuplicates());
        break;
          
      case 'groupByDomain':
        sendResponse(await groupTabsByDomain(request));
        break;
          
      case 'snoozeCurrent':
        const snoozeResult = await quickSnoozeCurrent(request.minutes);
        sendResponse(snoozeResult);
        break;
          
      case 'getSnoozedTabs':
        const snoozedTabs = await SnoozeService.getSnoozedTabs();
        sendResponse(snoozedTabs);
        break;
          
      case 'wakeSnoozedTab':
        const wakeResult = await SnoozeService.wakeTabs([request.tabId]);
        sendResponse({
          success: wakeResult.failed.length === 0,
          error: wakeResult.failed[0]?.error
        });
        break;

      case 'getClosedTabs':
        sendResponse(await ClosedTabsService.getClosedTabs({ since: request.since }));
        break;

      case 'reopenClosedTabs': {
        const { reopened, failed } = await ClosedTabsService.reopenTabs(request.ids);
        if (reopened.length > 0) logActivity('reopen', formatActionCounts({ reopen: reopened.length }), 'manual');
        sendResponse({ reopened, failed });
        break;
      }

      case 'clearClosedTabs':
        await ClosedTabsService.clearClosedTabs();
        sendResponse({ success: true });
        break;

      case 'rescheduleSnoozedTab':
        const rescheduledTab = await SnoozeService.rescheduleSnoozedTab(request.tabId, request.snoozeUntil);
        sendResponse({ success: true, tab: rescheduledTab });
        break;
          
      case 'wakeAllSnoozed':
        const wakeAllResult = await SnoozeService.wakeAllSnoozed();
        sendResponse({
          success: wakeAllResult.failed.length === 0,
          count: wakeAllResult.tabs,
          windows: wakeAllResult.windows,
          failedCount: wakeAllResult.failed.length
        });
        break;

      case 'deleteSnoozedTab':
        await SnoozeService.deleteSnoozedTab(request.tabId);
        sendResponse({ success: true });
        break;

      case 'restoreWindow':
        try {
          const restoreResult = await WindowService.restoreWindow(request.windowSnoozeId);
          sendResponse({
            success: restoreResult.success,
            result: restoreResult,
            error: restoreResult.failed[0]?.error
          });
        } catch (error) {
          console.error('Failed to restore window:', error);
          sendResponse({ success: false, error: error.message });
        }
        break;

      case 'deleteWindow':
        try {
          const deletedCount = await WindowService.deleteSnoozedWindow(request.windowSnoozeId);
          sendResponse({ success: true, deletedCount });
        } catch (error) {
          console.error('Failed to delete window:', error);
          sendResponse({ success: false, error: error.message });
        }
        break;

      case 'clearTestSnoozedTabs':
        const testPatterns = request.patterns || [];
        const allTestSnoozed = await SnoozeService.getSnoozedTabs();
        const tabsToClear = allTestSnoozed.filter(tab =>
          testPatterns.some(pattern => tab.url?.includes(pattern))
        );
        const removedCount = tabsToClear.length;
        for (const tab of tabsToClear) {
          await SnoozeService.deleteSnoozedTab(tab.id);
        }
        console.log(`Cleared ${removedCount} test snoozed tabs`);
        sendResponse({ success: true, removedCount });
        break;

        // Test Mode Operations
      case 'setTestTabTime':
        if (request.timeData) {
          await TabTimeService.setCreationTime(request.tabId, request.timeData.created);
          console.log(`Set test tab ${request.tabId} time data:`, request.timeData);
          sendResponse({ success: true });
        } else {
          sendResponse({ success: false, error: 'No timeData provided' });
        }
        break;
          
      case 'setTestTabOrigin':
        // Store test tab origin info for testing
        if (!state.testTabOrigins) {
          state.testTabOrigins = new Map();
        }
        state.testTabOrigins.set(request.tabId, {
          origin: request.origin,
          referrer: request.referrer
        });
        sendResponse({ success: true });
        break;
          
      case 'markTestTabSuspended':
        // Mark tab as suspended in test mode
        if (!state.testTabStates) {
          state.testTabStates = new Map();
        }
        state.testTabStates.set(request.tabId, { suspended: true });
        sendResponse({ success: true });
        break;

      case 'getConsoleLogs':
        sendResponse({ logs: await getRecordedLogs() });
        break;
          
      case 'getTestRuleExecutions':
        // Return test rule execution history (lookup by ID or name)
        let executions = [];
        if (state.testRuleExecutions) {
          executions = state.testRuleExecutions.get(request.ruleId) || [];
          // If not found by ID, try by name
          if (executions.length === 0) {
            // Find rule by name to get its ID
            const rule = state.rules?.find(r => r.name === request.ruleId);
            if (rule) {
              executions = state.testRuleExecutions.get(rule.id) || [];
            }
          }
        }
        sendResponse({ executions });
        break;
          
      case 'getTestMetrics':
        // Return test performance metrics
        const metrics = {
          avgExecutionTime: state.testMetrics?.avgExecutionTime || 0,
          totalExecutions: state.testMetrics?.totalExecutions || 0
        };
        sendResponse(metrics);
        break;
          
      case 'getPerformanceMetrics':
        // Return performance metrics for assertions
        const perfMetrics = state.performanceMetrics || {};
        sendResponse(perfMetrics);
        break;
          
      case 'analyzeDuplicates':
        // Analyze duplicates for test assertions
        const testTabs = (Array.isArray(request.tabs) ? request.tabs : null) || await chrome.tabs.query({});
        const testWindows = await chrome.windows.getAll();
        const testContext = buildContextForEngine(testTabs, testWindows);
        const dupeGroups = [];

        for (const [dupeKey, tabs] of Object.entries(testContext.idx.byDupeKey)) {
          if (tabs.length > 1) {
            dupeGroups.push({
              dupeKey,
              count: tabs.length,
              tabs: tabs.map(t => ({ id: t.id, url: t.url }))
            });
          }
        }

        sendResponse({ groups: dupeGroups });
        break;
          
      case 'getScheduledTriggers':
        // Return scheduled triggers for a rule
        const allTriggers = await scheduler.getScheduledTriggers();
        sendResponse({ triggers: allTriggers.filter(t => !request.ruleId || t.ruleId === request.ruleId) });
        break;
          
      case 'getRule':
        // Get a specific rule by ID
        const rule = state.rules.find(r => r.id === request.ruleId || r.name === request.ruleId);
        sendResponse({ success: !!rule, rule });
        break;

        // Export/Import Operations
      case 'exportData':
        // Call ExportImportService with explicit parameters
        await ensureStateLoaded();
        const exportResult = await ExportImportService.exportData(
          request.options,
          state
        );
        sendResponse(exportResult);
        break;

      case 'importData':
        // Call ExportImportService with explicit context
        await ensureStateLoaded(); // Imported rules and settings are merged into the state
        const importResult = await ExportImportService.importData(
          request.data,
          request.options,
          state,
          changeRules
        );
        sendResponse(importResult);
        break;

      case 'getMissingTabs': // What importData would open with the scope 'missing-tabs'
        sendResponse(await ExportImportService.getMissingTabs(request.data));
        break;

        // Scheduled Backup Operations (Phase 8.4)
      case 'getScheduledExportConfig':
        const config = await ScheduledExportService.getScheduledExportConfig();
        sendResponse({ config });
        break;

      case 'enableScheduledExports':
        await ScheduledExportService.enableScheduledExports(request.config);
        sendResponse({ success: true });
        break;

      case 'disableScheduledExports':
        await ScheduledExportService.disableScheduledExports();
        sendResponse({ success: true });
        break;

      case 'triggerManualBackup':
        const backupResult = await ScheduledExportService.triggerManualBackup(getExportContext);
        sendResponse(backupResult);
        break;

      case 'getBackupHistory':
        const backups = await ScheduledExportService.getBackupHistory();
        sendResponse({ backups });
        break;

      case 'deleteBackup':
        await ScheduledExportService.deleteBackup(request.downloadId, request.deleteFile);
        sendResponse({ success: true });
        break;

      case 'validateBackup':
        const validation = await ScheduledExportService.validateBackup(request.backup);
        sendResponse(validation);
        break;

        // ================================================================
        // TabTaskTick Phase 3.1: Side Panel Management
        // ================================================================

      case 'setSidePanel':
        // Swap between test panel and TabTaskTick panel
        try {
          const panelPath = request.panel === 'tabtasktick'
            ? 'sidepanel/panel.html'
            : 'test-panel/test-panel.html';

          await chrome.sidePanel.setOptions({
            path: panelPath,
            enabled: true
          });

          // Open the panel if requested
          if (request.open) {
            const window = await chrome.windows.getLastFocused();
            await chrome.sidePanel.open({ windowId: window.id });
          }

          sendResponse({ success: true, panel: request.panel });
        } catch (error) {
          console.error('Failed to set side panel:', error);
          sendResponse({ success: false, error: error.message });
        }
        break;

        // ================================================================
        // TabTaskTick Phase 2.6: Collection, Folder, Tab, Task Operations
        // ================================================================

        // Collection Operations
      case 'createCollection':
        const createdCollection = await CollectionService.createCollection(request.params);
        sendResponse({ success: true, collection: createdCollection });
        break;

      case 'updateCollection':
        const updatedCollection = await CollectionService.updateCollection(request.id, request.updates);
        if (request.updates.settings) {
          await ProgressiveSyncService.refreshSettings(request.id);
        }
        sendResponse({ success: true, collection: updatedCollection });
        break;

      case 'deleteCollection':
        await ProgressiveSyncService.untrackCollection(request.id);
        await CollectionService.deleteCollection(request.id);
        sendResponse({ success: true });
        break;

      case 'getCollection':
        const collection = await getCollection(request.id || request.collectionId);
        sendResponse({ success: true, collection });
        break;

      case 'getCollections':
        const collections = await selectCollections(request.filters || {});
        sendResponse({ success: true, collections });
        break;

      case 'getCompleteCollection':
        const completeCollection = await getCompleteCollection(request.id || request.collectionId);
        sendResponse({ success: true, collection: completeCollection });
        break;

        // Phase 8: Progressive Sync Operations
      case 'updateCollectionSettings':
        const updatedSettingsCollection = await CollectionService.updateCollectionSettings(
          request.collectionId || request.id,
          request.settings
        );
          // Refresh ProgressiveSyncService settings cache
        await ProgressiveSyncService.refreshSettings(request.collectionId || request.id);
        sendResponse({ success: true, collection: updatedSettingsCollection });
        break;

      case 'getSyncStatus':
        await ProgressiveSyncService.initialize(); // The message may have just started the service worker
        const syncStatus = ProgressiveSyncService.getSyncStatus(request.collectionId || request.id);
        sendResponse({ success: true, status: syncStatus });
        break;

      case 'syncCollectionFromWindow':
        const syncResult = await ProgressiveSyncService.syncCollectionFromWindow(request.collectionId);
        sendResponse(syncResult);
        break;

      case 'flushSync':
        // Manual flush trigger (for testing or user-requested sync)
        if (request.collectionId) {
          await ProgressiveSyncService.flush(request.collectionId);
        } else {
          await ProgressiveSyncService.flush(); // Flush all
        }
        sendResponse({ success: true });
        break;

        // Progressive Sync Diagnostic Handlers
      case 'checkProgressiveSyncInit':
        sendResponse({
          success: true,
          initialized: ProgressiveSyncService.isInitialized()
        });
        break;

      case 'getProgressiveSyncCache':
        sendResponse({
          success: true,
          cache: ProgressiveSyncService.getSettingsCache()
        });
        break;

      case 'checkCollectionSync':
        const collectionSyncInfo = await ProgressiveSyncService.getCollectionSyncInfo(request.collectionId);
        sendResponse({ success: true, ...collectionSyncInfo });
        break;

      case 'refreshProgressiveSyncCache':
        await ProgressiveSyncService.refreshAllSettings();
        const cacheAfterRefresh = ProgressiveSyncService.getSettingsCache();
        sendResponse({
          success: true,
          activeCollectionCount: Object.keys(cacheAfterRefresh).length,
          cache: cacheAfterRefresh
        });
        break;

      case 'getProgressiveSyncPending':
        sendResponse({
          success: true,
          pending: ProgressiveSyncService.getPendingChanges()
        });
        break;

      case 'getProgressiveSyncLogs':
        const logs = ProgressiveSyncService.getRecentLogs(request.limit || 500);
        sendResponse({
          success: true,
          logs,
          count: logs.length
        });
        break;

      case 'clearProgressiveSyncLogs':
        ProgressiveSyncService.clearLogs();
        sendResponse({ success: true });
        break;

        // Folder Operations
      case 'createFolder':
        const createdFolder = await FolderService.createFolder({
          ...request.params,
          collectionId: request.collectionId || request.params.collectionId
        });
        sendResponse({ success: true, folder: createdFolder });
        break;

      case 'updateFolder':
        const updatedFolder = await FolderService.updateFolder(request.id, request.updates);
        sendResponse({ success: true, folder: updatedFolder });
        break;

      case 'deleteFolder':
        await FolderService.deleteFolder(request.id);
        sendResponse({ success: true });
        break;

      case 'getFoldersByCollection':
        const collectionFolders = await getFoldersByCollection(request.collectionId);
        sendResponse({ success: true, folders: collectionFolders });
        break;

        // Tab Operations
      case 'addPageToCollection':
        sendResponse({ success: true, ...await CollectionService.addPage(request.params) });
        break;

      case 'createTab':
        const createdTab = await TabService.createTab({
          ...request.params,
          folderId: request.folderId || request.params.folderId
        });
        sendResponse({ success: true, tab: createdTab });
        break;

      case 'updateTab':
        const tabId = request.tabId || request.id;
        const updatedTab = await TabService.updateTab(tabId, request.updates);
        sendResponse({ success: true, tab: updatedTab });
        break;

      case 'deleteTab':
        await TabService.deleteTab(request.id);
        sendResponse({ success: true });
        break;

      case 'getTab': {
        const id = request.tabId || request.id;
        const chromeTabId = Number(id); // Of an open tab. Otherwise it is the ID of a saved one (UUID)
        if (!isNaN(chromeTabId)) await ProgressiveSyncService.flush(); // A new tab may be about to be saved
        const tab = isNaN(chromeTabId) ? await getTab(id) : await TabService.findSavedTab(chromeTabId);
        const collection = tab?.collectionId ? await getCollection(tab.collectionId) : null;
        sendResponse({ success: true, tab, collection });
        break;
      }

      case 'showNotification':
        showNotification(request.title || 'TabTaskTick', request.message || '');
        sendResponse({ success: true });
        break;

      case 'getTabsByFolder':
        const folderTabs = await getTabsByFolder(request.folderId);
        sendResponse({ success: true, tabs: folderTabs });
        break;

      case 'getUngroupedTabs':
        // Get tabs with folderId === null for a specific collection
        // Note: Can't use index for null, so we filter all tabs
        const allTabsForUngrouped = await getAllTabs();
        const ungroupedTabsForCollection = allTabsForUngrouped.filter(tab =>
          tab.folderId === null && tab.collectionId === request.collectionId
        );
          // Sort by position (window-level ordering)
        ungroupedTabsForCollection.sort((a, b) => a.position - b.position);
        sendResponse({ success: true, tabs: ungroupedTabsForCollection });
        break;

        // Task Operations
      case 'createTask':
        const createdTask = await TaskService.createTask(request.params);
        sendResponse({ success: true, task: createdTask });
        break;

      case 'updateTask':
        const updatedTask = await TaskService.updateTask(request.id, request.updates);
        sendResponse({ success: true, task: updatedTask });
        break;

      case 'reorderTasks':
        await TaskService.reorderTasks(request.taskIds);
        sendResponse({ success: true });
        break;

      case 'deleteTask':
        await TaskService.deleteTask(request.id);
        sendResponse({ success: true });
        break;

      case 'addTaskComment':
        const taskWithComment = await TaskService.addComment(request.taskId, request.text);
        sendResponse({ success: true, task: taskWithComment });
        break;

      case 'getTasks':
        const tasks = await selectTasks(request.filters || {});
        sendResponse({ success: true, tasks });
        break;

      case 'getTask':
        const task = await getTask(request.id);
        sendResponse({ success: true, task });
        break;

        // TabTaskTick Phase 6: Orchestration service message handlers
      case 'captureWindow':
        const captureResult = await captureWindow({
          windowId: request.windowId,
          metadata: request.metadata,
          keepActive: request.keepActive
        });
        sendResponse({ success: true, ...captureResult });
        break;

      case 'restoreCollection':
        console.log('[background] restoreCollection requested:', {
          collectionId: request.collectionId,
          createNewWindow: request.createNewWindow,
          windowId: request.windowId
        });

        const collectionRestoreResult = await RestoreCollectionService.restoreCollection({
          collectionId: request.collectionId,
          createNewWindow: request.createNewWindow,
          windowId: request.windowId,
          focused: request.focused,
          windowState: request.windowState
        });

        console.log('[background] restoreCollection complete - result:', {
          success: !!collectionRestoreResult.collection,
          collectionId: collectionRestoreResult.collection?.id,
          collectionName: collectionRestoreResult.collection?.name,
          windowId: collectionRestoreResult.collection?.windowId,
          isActive: collectionRestoreResult.collection?.isActive,
          hasSettings: !!collectionRestoreResult.collection?.settings,
          trackingEnabled: collectionRestoreResult.collection?.settings?.trackingEnabled
        });

        // Phase 8: Track restored collection (now active)
        if (collectionRestoreResult.collection && collectionRestoreResult.collection.isActive) {
          console.log('[background] ✓ Collection is active, calling trackCollection for', collectionRestoreResult.collection.id);
          try {
            await ProgressiveSyncService.trackCollection(collectionRestoreResult.collection.id);
            console.log('[background] ✓ trackCollection completed successfully');
          } catch (error) {
            console.error('[background] ✗ trackCollection failed:', error);
          }
        } else {
          console.warn('[background] ✗ NOT tracking collection:', {
            hasCollection: !!collectionRestoreResult.collection,
            isActive: collectionRestoreResult.collection?.isActive,
            windowId: collectionRestoreResult.collection?.windowId
          });
        }

        sendResponse({ success: true, ...collectionRestoreResult });
        break;

      case 'openTaskTabs':
        const openResult = await TaskExecutionService.openTaskTabs(request.taskId);
        sendResponse({ success: true, ...openResult });
        break;

        // TabTaskTick Phase 9: Collection Import/Export
      case 'exportCollection':
        const collectionExportResult = await CollectionExportService.exportCollection(
          request.collectionId,
          request.options || {}
        );
        sendResponse({ success: true, ...collectionExportResult });
        break;

      case 'exportCollections':
        const exportMultipleResult = await CollectionExportService.exportCollections(
          request.collectionIds,
          request.options || {}
        );
        sendResponse({ success: true, ...exportMultipleResult });
        break;

      case 'exportAllCollections':
        // Get all collection IDs
        const allCollections = await selectCollections({});
        const allCollectionIds = allCollections.map(c => c.id);
        const exportAllResult = await CollectionExportService.exportCollections(
          allCollectionIds,
          request.options || {}
        );
        sendResponse({ success: true, ...exportAllResult });
        break;

      case 'importCollections':
        const collectionImportResult = await CollectionImportService.importCollections(
          request.data,
          request.options || {}
        );
        sendResponse({ success: true, ...collectionImportResult });
        break;

        // Context Menus (for testing)
      case 'setupContextMenus':
        await setupContextMenus();
        sendResponse({ success: true });
        break;

      default:
        sendResponse({ success: false, error: 'Unknown action' });
      }
    } catch (error) {
      console.error('Error handling message:', error);
      sendResponse({ success: false, error: error.message });
    }
  })();
  
  return true; // Keep message channel open for async response
});

function showNotification(title, message, { id = '', ...options } = {}) {
  chrome.notifications.create(id, { type: 'basic', iconUrl: 'icons/icon-128.png', title, message, ...options });
}

const RULES_NOTIFICATION = 'rules-switched-off';

/** The rules also carry a note on the dashboard, in case this one is missed */
function notifyAboutSwitchedOffRules(count) {
  showNotification(t('rules_switchedOffTitle'), tPlural('rules_switchedOffMessage', count), {
    id: RULES_NOTIFICATION,
    requireInteraction: true // The update may be installed while nobody is looking
  });
}

chrome.notifications.onClicked.addListener(safeAsyncListener(async id => {
  if (id !== RULES_NOTIFICATION) return;
  await chrome.notifications.clear(id);
  await chrome.tabs.create({ url: chrome.runtime.getURL('dashboard/dashboard.html#rules') });
}));

// ============================================================================
// Tab Operations
// ============================================================================

/**
 * Save a window as a collection, and keep the collection up to date while the window is open
 * @param {object} options - See CaptureWindowService.captureWindow
 */
async function captureWindow(options) {
  const result = await CaptureWindowService.captureWindow(options);
  if (result.collection.isActive) {
    try {
      await ProgressiveSyncService.trackCollection(result.collection.id);
    } catch (error) {
      console.error('The window is saved, but later changes are not:', error);
    }
  }
  return result;
}

/**
 * Close the copies of pages that are open more than once, for the popup, the shortcut and the
 * context menu. Of each page stays a pinned tab, or else the one the user is looking at, or else
 * the oldest.
 *
 * @param {number|null} [windowId] - Only look at the tabs of this window. Default: all windows
 * @returns {Promise<{closedCount: number, closedAt: number|undefined}>} How many tabs were closed, and
 *   the `closedAt` with which they are on the list of closed tabs
 */
async function findAndCloseDuplicates(windowId = null) {
  await ensureStateLoaded();
  const protectPinned = state.settings.skipPinnedByDefault;
  const closedBy = await getClosedBy('duplicates');
  const results = await ruleRuns(() => (windowId === null
    ? deduplicate({ scope: 'global', strategy: 'preferred', protectPinned, closedBy })
    : WindowService.deduplicateWindow(windowId, 'preferred', false, protectPinned, closedBy)));
  const closedCount = results.filter(result => result.success).length;

  // Update statistics (side effects stay in caller)
  if (closedCount > 0) {
    state.statistics.duplicatesRemoved += closedCount;
    await chrome.storage.local.set({ statistics: state.statistics });

    // Log activity
    logActivity('close', formatActionCounts({ 'close-duplicates': closedCount }), 'manual');
  }

  return { closedCount, closedAt: closedBy?.time };
}

/** Where a snoozed tab comes back, as set on the options page */
async function getRestorationMode() {
  await ensureStateLoaded(); // Without it, the setting would be the default if the worker has only just started
  return state.settings.tabRestorationMode || 'original';
}

/** For every way in which the user can snooze tabs. What a rule snoozes is noted with the rule */
function logSnoozed(count) {
  if (count > 0) logActivity('snooze', formatActionCounts({ snooze: count }), 'manual');
}

/** For actions without a page that could say which tabs were not snoozed */
function notifyAboutLeftOpen(leftOpen) {
  if (leftOpen?.length > 0) showNotification(t('snooze_leftOpen_title'), formatLeftOpen(leftOpen));
}

/** End of a snooze that was chosen from the right-click menu */
function getMenuSnoozeEnd(choice) {
  if (choice === '1h') return Date.now() + 60 * 60 * 1000;
  if (choice === '3h') return Date.now() + 3 * 60 * 60 * 1000;
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  return tomorrow.setHours(9, 0, 0, 0);
}

// Quick snooze current tab
async function quickSnoozeCurrent(minutes = 120) {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (activeTab) {
    const snoozeUntil = Date.now() + (minutes * 60 * 1000);
    const { snoozed, leftOpen } = await SnoozeService.snoozeTabs([activeTab.id], snoozeUntil, {
      reason: 'quick_action',
      restorationMode: await getRestorationMode()
    });
    logSnoozed(snoozed.length);
    return { success: true, tabId: activeTab.id, count: snoozed.length, leftOpen };
  }
  return { success: false, error: 'No active tab' };
}

/**
 * Groups tabs by domain for the user, and notes it in the history. If tab groups are protected in the
 * settings, only tabs that are in no group yet.
 *
 * @param {Object} options
 * @param {'targeted'|'per_window'|'global'} [options.scope] - See groupTabs
 * @param {number} [options.windowId] - The window to group, or to group all tabs in
 * @returns {Promise<Object>} As for groupTabs, and `keptInGroups`: how many tabs were left in their
 *   groups because of the setting, and `undoId` for undo(), if anything was grouped
 */
async function groupTabsByDomain({ scope = 'targeted', windowId }) {
  await ensureStateLoaded();
  const tabs = await chrome.tabs.query(scope === 'targeted' ? { windowId } : {});
  const tabsToGroup = state.settings.keepGroupsByDefault ? tabs.filter(tab => !isGrouped(tab)) : tabs;
  const before = await UndoService.takeSnapshot();
  const result = await groupTabs(tabsToGroup.map(tab => tab.id), { byDomain: true, scope, targetWindowId: windowId });

  const changedGroups = result.results.filter(step => step.success).length; // New ones, and those that got more tabs
  let undoId = null;
  if (changedGroups > 0) {
    logActivity('group', tPlural('activity_groupedByDomain', changedGroups), 'manual');
    undoId = await UndoService.remember(before, {
      groupedTabIds: result.plan.flatMap(step => step.tabIds),
      data: { name: t('dashboard_groups_groupByDomainBtn') }
    });
  }
  return { ...result, undoId, keptInGroups: tabs.length - tabsToGroup.length };
}

// ============================================================================
// Command Handlers
// ============================================================================

chrome.commands.onCommand.addListener(safeAsyncListener(async (command) => {
  console.log('Command received:', command);

  switch (command) {
  case 'quick_snooze':
    notifyAboutLeftOpen((await quickSnoozeCurrent()).leftOpen);
    break;

  case 'group_by_domain':
    await groupTabsByDomain({ windowId: (await chrome.windows.getCurrent()).id });
    break;

  case 'close_duplicates':
    // Route through engine (already uses getEngine())
    await findAndCloseDuplicates();
    break;
  }
}));

// ============================================================================
// Context Menus
// ============================================================================

// Titles are keys of messages. The entries for pages are all in one entry with the name of the
// extension. Without it Chrome makes one itself, from the long name, and leaves out its "&"
const PAGE_MENU = { id: 'tabtasktick', title: 'TabTaskTick', contexts: ['page'] };
const CONTEXT_MENU = [
  { id: 'snooze-tab', title: 'menu_snoozeTab' },
  { id: 'snooze-1h', parentId: 'snooze-tab', title: 'menu_for1Hour' },
  { id: 'snooze-3h', parentId: 'snooze-tab', title: 'menu_for3Hours' },
  { id: 'snooze-tomorrow', parentId: 'snooze-tab', title: 'menu_untilTomorrow' },

  { id: 'snooze-window', title: 'popup_action_snoozeWindow' },
  { id: 'snooze-window-1h', parentId: 'snooze-window', title: 'menu_for1Hour' },
  { id: 'snooze-window-3h', parentId: 'snooze-window', title: 'menu_for3Hours' },
  { id: 'snooze-window-tomorrow', parentId: 'snooze-window', title: 'menu_untilTomorrow' },

  { id: 'separator-save', type: 'separator' },
  { id: 'add-to-collection', title: 'modal_collection_title' },
  { id: 'create-task-for-tab', title: 'menu_createTaskForTab' },
  { id: 'add-note-to-tab', title: 'modal_note_title' },

  { id: 'separator-manage', type: 'separator' },
  { id: 'dedupe-window', title: 'menu_removeDuplicates' },

  { id: 'export', title: 'menu_backupTabs' },
  { id: 'export-current-window', parentId: 'export', title: 'menu_backupWindow' },
  { id: 'export-all-windows', parentId: 'export', title: 'menu_backupAllWindows' },

  { id: 'rules', title: 'dashboard_overview_filterRules' },
  { id: 'create-rule-for-domain', parentId: 'rules', title: 'menu_createRuleForDomain' },
  { id: 'create-rule-for-url', parentId: 'rules', title: 'menu_createRuleForUrl' },

  // Toolbar icon
  { id: 'save-window-as-collection', title: 'menu_saveWindow', contexts: ['action'] },
  { id: 'open-side-panel', title: 'menu_openSidePanel', contexts: ['action'] }
];

async function setupContextMenus() {
  // Wait for removeAll to complete before creating new menus
  await new Promise((resolve) => {
    chrome.contextMenus.removeAll(resolve);
  });

  chrome.contextMenus.create(PAGE_MENU);
  for (const { title, ...item } of CONTEXT_MENU) {
    chrome.contextMenus.create({
      ...(!item.contexts && { contexts: ['page'], parentId: PAGE_MENU.id }),
      ...(title && { title: t(title) }),
      ...item
    });
  }
}

/**
 * Create a rule template for tabs matching the given tab's domain or URL
 * Opens the dashboard with a pre-filled rule for the user to customize
 * @param {object} tab - The tab to create a rule for
 * @param {string} mode - Either 'domain' or 'url'
 */
async function createRuleForTab(tab, mode = 'domain') {
  try {
    const { hostname, pathname } = new URL(tab.url);
    const domain = extractDomain(tab.url); // As the condition "Domain" reads it
    const [target, condition] = mode === 'url'
      ? [
        pathname === '/' ? hostname : hostname + pathname,
        { subject: 'url', operator: 'startsWith', value: tab.url.split(/[?#]/)[0] }
      ]
      : [domain, { subject: 'domain', operator: 'eq', value: domain }];

    // The actions are left for the user to choose. What it leaves alone comes from the settings
    const ruleTemplate = {
      name: t('menu_ruleName', target),
      enabled: false,
      when: { all: [condition] },
      then: [],
      trigger: { type: 'immediate' } // As for any new rule in the editor
    };

    // Open dashboard to rules view with the template
    const dashboardUrl = chrome.runtime.getURL('dashboard/dashboard.html');
    const existingDashboard = await chrome.tabs.query({ url: dashboardUrl });

    if (existingDashboard.length > 0) {
      // Focus existing dashboard and send the rule template
      await chrome.tabs.update(existingDashboard[0].id, { active: true });
      await chrome.windows.update(existingDashboard[0].windowId, { focused: true });
      try {
        await chrome.tabs.sendMessage(existingDashboard[0].id, {
          action: 'openRuleModal',
          rule: ruleTemplate
        });
      } catch {
        // It is suspended, or did not load. It opens the template when it does
        await chrome.storage.local.set({ pendingRuleTemplate: ruleTemplate });
        await chrome.tabs.reload(existingDashboard[0].id);
      }
    } else {
      // Open new dashboard tab
      const dashboardTab = await chrome.tabs.create({ url: dashboardUrl });

      // Wait for dashboard to load, then send the rule template
      // We'll listen for a message from the dashboard indicating it's ready
      const onDashboardReady = (message, sender) => {
        if (sender.tab?.id === dashboardTab.id && message.action === 'dashboardReady') {
          chrome.runtime.sendMessage({
            action: 'openRuleModal',
            rule: ruleTemplate,
            targetTabId: dashboardTab.id
          });
          chrome.runtime.onMessage.removeListener(onDashboardReady);
        }
      };

      chrome.runtime.onMessage.addListener(onDashboardReady);

      // Also store the template temporarily in case the message doesn't work
      await chrome.storage.local.set({ pendingRuleTemplate: ruleTemplate });
    }

  } catch (error) {
    console.error('Failed to create rule for tab:', error);
  }
}

/**
 * Export tabs from context menu
 * @param {string} scope - Either 'current-window' or 'all-windows'
 * @param {number} windowId - The window ID (required for current-window scope)
 */
async function exportFromContextMenu(scope, windowId = null) {
  try {
    // Call ExportImportService with appropriate options
    const options = {
      scope,
      currentWindowId: windowId,
      format: 'json',
      includeGroups: true,
      includeRules: true,
      includeSnoozed: true,
      includeCollections: true // Include collections and tasks from IndexedDB
    };

    await ensureStateLoaded();
    const exportData = await ExportImportService.exportData(
      options,
      state
    );

    // ExportImportService returns the raw export data object, not {success, data}
    if (exportData && !exportData.error) {
      // Create a download with the exported data
      const timestamp = new Date().toISOString().replace(/:/g, '-').split('.')[0];
      const filename = scope === 'current-window'
        ? `tabmaster-window-${windowId}-${timestamp}.json`
        : `tabmaster-all-windows-${timestamp}.json`;

      const content = JSON.stringify(exportData, null, 2);

      // Service workers can't use URL.createObjectURL, so we use data URL instead
      const dataUrl = 'data:application/json;charset=utf-8,' + encodeURIComponent(content);

      await chrome.downloads.download({
        url: dataUrl,
        filename,
        saveAs: true
      });
    } else {
      console.error('Export failed:', exportData?.error || 'Unknown error');
    }
  } catch (error) {
    console.error('Failed to export from context menu:', error);
  }
}

/**
 * Save a window as a collection, and say so: no page of the extension is open that could
 * @param {number} windowId - The window ID
 */
async function saveWindowFromContextMenu(windowId) {
  const tabs = await chrome.tabs.query({ windowId });
  if (!tabs.some(getSavableUrl)) {
    showNotification(t('menu_windowNotSaved'), t('menu_windowWithoutPages'));
    return;
  }

  try {
    const { collection, stats } = await captureWindow({
      windowId,
      metadata: { name: CaptureWindowService.suggestCollectionName(tabs) }
    });
    showNotification(t('menu_windowSaved'), tPlural('menu_windowSavedAs', stats.tabsCaptured, collection.name));
  } catch (error) {
    console.error('Failed to save window as collection:', error);
    showNotification(t('menu_windowNotSaved'), error.message);
  }
}

chrome.contextMenus.onClicked.addListener(safeAsyncListener(async (info, tab) => {
  switch (info.menuItemId) {
  case 'snooze-1h':
  case 'snooze-3h':
  case 'snooze-tomorrow': {
    const choice = info.menuItemId.replace('snooze-', '');
    const { snoozed, leftOpen } = await SnoozeService.snoozeTabs([tab.id], getMenuSnoozeEnd(choice), {
      reason: `context_menu_${choice}`,
      restorationMode: await getRestorationMode()
    });
    logSnoozed(snoozed.length);
    notifyAboutLeftOpen(leftOpen);
    break;
  }
  case 'create-rule-for-domain':
    await createRuleForTab(tab, 'domain');
    break;
  case 'create-rule-for-url':
    await createRuleForTab(tab, 'url');
    break;
  case 'export-current-window':
    await exportFromContextMenu('current-window', tab.windowId);
    break;
  case 'export-all-windows':
    await exportFromContextMenu('all-windows');
    break;
  case 'snooze-window-1h':
  case 'snooze-window-3h':
  case 'snooze-window-tomorrow': {
    const choice = info.menuItemId.replace('snooze-window-', '');
    const { tabCount, leftOpen } = await WindowService.snoozeWindow(tab.windowId, getMenuSnoozeEnd(choice) - Date.now(), {
      reason: `context_menu_window_${choice}`,
      restorationMode: await getRestorationMode()
    });
    logSnoozed(tabCount);
    notifyAboutLeftOpen(leftOpen);
    break;
  }
  case 'dedupe-window':
    await findAndCloseDuplicates(tab.windowId);
    break;

    // TabTaskTick: Context menu handlers (Phase 5)
  case 'add-to-collection':
    // Open collection selector modal
    chrome.windows.create({
      url: chrome.runtime.getURL('lib/modals/collection-selector.html') +
          `?tabId=${tab.id}&url=${encodeURIComponent(tab.url)}&title=${encodeURIComponent(tab.title)}`,
      type: 'popup',
      width: 500,
      height: 600
    });
    break;

  case 'create-task-for-tab':
    // Open task creation modal with tab pre-filled
    chrome.windows.create({
      url: chrome.runtime.getURL('lib/modals/task-modal.html') +
          `?summary=${encodeURIComponent(tab.title)}&tabId=${tab.id}&url=${encodeURIComponent(tab.url)}&title=${encodeURIComponent(tab.title)}`,
      type: 'popup',
      width: 600,
      height: 700
    });
    break;

  case 'add-note-to-tab':
    // Open note modal
    chrome.windows.create({
      url: chrome.runtime.getURL('lib/modals/note-modal.html') +
          `?tabId=${tab.id}&url=${encodeURIComponent(tab.url)}&title=${encodeURIComponent(tab.title)}`,
      type: 'popup',
      width: 500,
      height: 400
    });
    break;

  case 'save-window-as-collection':
    await saveWindowFromContextMenu(tab.windowId);
    break;

  case 'open-side-panel':
    // Open the side panel
    try {
      await chrome.sidePanel.open({ windowId: tab.windowId });
      console.log('Side panel opened');
    } catch (error) {
      console.error('Error opening side panel:', error);
    }
    break;
  }
}));

// ============================================================================
// Alarm Handlers
// ============================================================================

chrome.alarms.onAlarm.addListener(safeAsyncListener(async (alarm) => {
  if (alarm.name.startsWith('snooze_')) {
    await SnoozeService.handleAlarm(alarm);
  } else if (alarm.name === 'scheduled_backup') {
    // Phase 8.4: Delegate to ScheduledExportService
    await ScheduledExportService.handleAlarm(alarm, getExportContext);
  } else {
    await scheduler.handleAlarm(alarm);
  }
}));

// A backup counts once its file is saved. If Chrome asks the user where, that can take hours
chrome.downloads.onChanged.addListener(safeAsyncListener(ScheduledExportService.handleDownloadChanged));

// ============================================================================
// Export/Import Functions - Now handled by ExportImportService
// ============================================================================
// All export/import logic has been moved to /services/ExportImportService.js
// Message handlers above call the service with explicit parameters


// ============================================================================
// Startup
// ============================================================================

async function startMonitoring() {
  console.log('TabTaskTick monitoring started');
}

// Load snoozed tabs on every worker start, not only when an alarm fires: Chrome clears alarms
// when the extension updates, so waiting for one would leave snoozed tabs asleep.
// Independent of the state below, so a failure there cannot stop tabs from waking.
SnoozeService.initialize().catch(error => {
  console.error('Failed to load snoozed tabs:', error);
});

// The same applies to scheduled backups.
ScheduledExportService.initialize().catch(error => {
  console.error('Failed to schedule backups:', error);
});

// And to the times at which tabs were opened, which rules and backups need.
TabTimeService.initialize({ onWindowsRestored: ClosedTabsService.followWindows }).catch(error => {
  console.error('Failed to load when tabs were opened:', error);
});

UndoService.initialize();

ClosedTabsService.initialize().catch(error => {
  console.error('Failed to delete old closed tabs:', error);
});

// Initialize state on script load
(async function initializeOnLoad() {
  try {
    await ensureStateLoaded();
    await loadDomainCategories();
    // CRITICAL: On every service worker load, not only in onStartup/onInstalled. Chrome clears
    // alarms when the extension updates, and "once" rules may have missed their time.
    await syncRuleSchedules();
    console.log('Initial state loaded and scheduler initialized');
  } catch (error) {
    console.error('Error loading initial state:', error);
  }
})();

// Listen for test mode changes
chrome.storage.onChanged.addListener(safeAsyncListener(async (changes, namespace) => {
  if (namespace === 'local' && changes.testModeActive) {
    const testModeActive = changes.testModeActive.newValue;
    const wasActive = changes.testModeActive.oldValue;

    if (testModeActive && !wasActive) {
      // Entering test mode - snapshot and disable production rules
      console.log('Entering test mode - disabling production rules');

      // Save snapshot of current rules state
      await ensureStateLoaded(); // This change may have just started the service worker
      const rulesSnapshot = state.rules.map(r => ({
        id: r.id,
        enabled: r.enabled
      }));
      await chrome.storage.local.set({ rulesSnapshot });

      // Disable all non-test rules
      await changeRules(rules => rules.map(rule =>
        (rule.enabled && !rule.flags?.test ? { ...rule, enabled: false } : rule)));

    } else if (!testModeActive && wasActive) {
      // Exiting test mode - restore production rules
      console.log('Exiting test mode - restoring production rules');

      // Get the snapshot
      const { rulesSnapshot } = await chrome.storage.local.get('rulesSnapshot');

      if (rulesSnapshot) {
        // Restore original enabled states. The rules go on as before, so none runs right away.
        await changeRules(rules => rules.map(rule => {
          const snapshot = rulesSnapshot.find(({ id }) => id === rule.id);
          return snapshot ? { ...rule, enabled: snapshot.enabled } : rule;
        }), { runStarted: false });

        await chrome.storage.local.remove('rulesSnapshot');
      }
    }
  }
}));

// Export for testing
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    state,
    executeRule,
    previewRule,
    scheduler
  };
}
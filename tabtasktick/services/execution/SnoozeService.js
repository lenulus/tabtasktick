/**
 * @file SnoozeService - Tab and window snoozing with automatic restoration
 *
 * @description
 * The SnoozeService manages all tab snoozing and waking operations, serving as the single
 * source of truth for snooze-related functionality. It handles closing tabs temporarily,
 * storing their metadata, scheduling automatic wake-ups with chrome.alarms, and restoring
 * tabs to their original state.
 *
 * Key features include window snoozing (entire windows are snoozed and restored together),
 * flexible restoration modes (original window, current window, or new window), group
 * preservation, and robust alarm handling with periodic fallback checks. The service loads
 * its state on demand to handle service worker restarts in Manifest V3.
 *
 * Rules that keep snoozed tabs safe:
 * - The stored list is the source of truth. One alarm is derived from it (the next wake
 *   time), so alarms can be rebuilt at any time and a stray alarm does nothing.
 * - Every change edits the current in-memory list synchronously and then saves it, so
 *   overlapping operations cannot overwrite each other.
 * - An entry is removed only after its tab has opened. A tab that cannot be opened stays
 *   snoozed, carries a `wakeError`, and is retried by the periodic check.
 * - Entries being woken are claimed first, so two triggers never open the same tab twice.
 * - Tabs that could not come back the way they were stay open: private tabs, whose addresses
 *   must not be stored, and local files that Chrome does not let the extension open.
 *
 * All snooze operations (manual, rule-based, keyboard shortcuts, context menus) route
 * through this service to ensure consistent behavior across all surfaces.
 *
 * @module services/execution/SnoozeService
 *
 * @architecture
 * - Layer: Execution Service
 * - Dependencies: WindowService (restoreWindow, cleanupOrphanedWindowMetadata)
 * - Used By: WindowService, ExportImportService, executeSnoozeOperations, background message handlers, rules engine
 * - Storage: chrome.storage.local (snoozed tabs metadata)
 * - Scheduling: chrome.alarms (next wake-up time + periodic fallback)
 *
 * @example
 * // Basic tab snooze
 * import * as SnoozeService from './services/execution/SnoozeService.js';
 *
 * await SnoozeService.initialize();
 * const snoozeUntil = Date.now() + (60 * 60 * 1000); // 1 hour
 * await SnoozeService.snoozeTabs([tabId], snoozeUntil, { reason: 'manual' });
 *
 * @example
 * // Window snooze with restoration mode
 * const windowSnoozeId = `window_${Date.now()}`;
 * await SnoozeService.snoozeTabs(
 *   [tab1Id, tab2Id, tab3Id],
 *   snoozeUntil,
 *   {
 *     reason: 'window_snooze',
 *     windowSnoozeId,
 *     sourceWindowId: windowId,
 *     restorationMode: 'original' // or 'current', 'new'
 *   }
 * );
 */

import { cleanupOrphanedWindowMetadata, restoreWindow } from './WindowService.js';
import { removeTabs } from '../utils/closingTabs.js';
import { createBrowserWindow, findOpenWindow } from '../utils/windowCreation.js';

// Service state
let snoozedTabs = [];
let loadPromise = null;
const wakingIds = new Set(); // Entries whose tabs are being opened right now
const SNOOZE_STORAGE_KEY = 'snoozedTabs';
const NEXT_WAKE_ALARM_NAME = 'snooze_next_wake';
const PERIODIC_ALARM_NAME = 'snooze_periodic_check';

/**
 * Loads the snoozed list once per service worker lifetime.
 * Every caller shares the same load, so a slow second read cannot replace newer changes.
 */
function ensureInitialized() {
  if (!loadPromise) {
    loadPromise = loadSnoozedTabs().catch(error => {
      loadPromise = null; // Let the next caller retry
      throw error;
    });
  }
  return loadPromise;
}

/**
 * Initializes the SnoozeService.
 *
 * Loads snoozed tabs from storage and makes sure their alarms exist. Call this every time
 * the background service worker starts, not only from onInstalled/onStartup: Chrome clears
 * alarms when an extension updates and may drop them at other times, and nothing would wake
 * until something else happened to load this service.
 *
 * Safe to call repeatedly. Snoozes that are already due are woken by the alarm.
 *
 * @returns {Promise<void>}
 *
 * @example
 * // At the top level of the background service worker
 * import * as SnoozeService from './services/execution/SnoozeService.js';
 *
 * SnoozeService.initialize().catch(error => console.error('Failed to load snoozed tabs:', error));
 */
export async function initialize() {
  await ensureInitialized();
}

/**
 * Why a tab cannot be snoozed: it could not come back the way it is
 *
 * @param {chrome.tabs.Tab} tab
 * @returns {Promise<'private'|'localFile'|null>} Null if it can be snoozed. The addresses of private
 *   tabs must not be stored, and Chrome opens local files only if the user has allowed it
 */
export async function getReasonToStayOpen(tab) {
  if (tab.incognito) return 'private';
  const isLocalFile = getUrl(tab)?.startsWith('file:');
  return isLocalFile && !await chrome.extension.isAllowedFileSchemeAccess() ? 'localFile' : null;
}

/** The address of a tab. `url` is empty while a new tab is still loading */
function getUrl(tab) {
  return tab.url || tab.pendingUrl;
}

/**
 * Snoozes one or more tabs until a specified time.
 *
 * Stores the tabs' metadata (URL, title, favicon, group), schedules their wake-up, and only
 * then closes them. If the metadata cannot be saved, the tabs stay open. Tabs can be part of
 * a window snooze operation and support flexible restoration modes.
 *
 * @param {number[]} tabIds - Array of chrome.tabs.Tab IDs to snooze
 * @param {number} snoozeUntil - Unix timestamp (milliseconds) when tabs should wake up
 * @param {Object} [options={}] - Snooze configuration options
 * @param {string} [options.reason='manual'] - Reason for snoozing (e.g., 'manual', 'rule', 'window_snooze')
 * @param {string} [options.windowSnoozeId] - If part of a window snooze, the shared window snooze ID
 * @param {number} [options.sourceWindowId] - Window to restore it to. Default: the one it is in
 * @param {string} [options.restorationMode='original'] - Restoration mode: 'original' (source window), 'current' (focused window), or 'new' (new window)
 *
 * @returns {Promise<Object>} Result
 * @returns {object[]} return.snoozed - Entries of the tabs that were snoozed
 * @returns {{tabId: number, reason: 'private'|'localFile'}[]} return.leftOpen - Tabs that stay open,
 *   because they could not come back. `formatLeftOpen` has the text for the user
 *
 * @throws {Error} If none of the tabs exist, or the snoozed list cannot be saved
 *   (a tab that is missing while others exist is logged and skipped)
 *
 * @example
 * // Snooze single tab for 1 hour
 * const tabId = 123;
 * const snoozeUntil = Date.now() + (60 * 60 * 1000);
 * await snoozeTabs([tabId], snoozeUntil, { reason: 'manual' });
 *
 * @example
 * // Snooze multiple tabs with window context
 * const tabIds = [123, 456, 789];
 * const windowId = (await chrome.windows.getLastFocused()).id;
 * const windowSnoozeId = `window_${Date.now()}_${windowId}`;
 * await snoozeTabs(tabIds, snoozeUntil, {
 *   reason: 'window_snooze',
 *   windowSnoozeId,
 *   sourceWindowId: windowId,
 *   restorationMode: 'original'
 * });
 *
 * @example
 * // Legacy signature (backward compatible)
 * await snoozeTabs([tabId], snoozeUntil, 'manual'); // reason as string
 */
export async function snoozeTabs(tabIds, snoozeUntil, options = {}) {
  await ensureInitialized();

  // Support legacy signature: snoozeTabs(tabIds, snoozeUntil, 'reason')
  const isLegacyCall = typeof options === 'string';
  const snoozeReason = isLegacyCall ? options : (options.reason || 'manual');
  const windowSnoozeId = isLegacyCall ? null : options.windowSnoozeId;
  const sourceWindowId = isLegacyCall ? null : options.sourceWindowId;
  const restorationMode = isLegacyCall ? 'original' : (options.restorationMode || 'original');

  const newSnoozedTabs = [];
  const leftOpen = [];
  const groupInfoById = new Map();
  const now = Date.now();

  for (const tabId of tabIds) {
    try {
      const tab = await chrome.tabs.get(tabId);
      const url = getUrl(tab);
      const reason = await getReasonToStayOpen(tab);
      if (reason) {
        leftOpen.push({ tabId, reason });
        continue;
      }

      const snoozedTab = {
        id: `snoozed_${now}_${tab.id}`,
        url,
        title: tab.title,
        favIconUrl: tab.favIconUrl,
        pinned: tab.pinned || false,
        snoozeUntil,
        snoozeReason,
        originalTabId: tab.id,
        sourceWindowId: sourceWindowId ?? tab.windowId,
        groupId: tab.groupId > 0 ? tab.groupId : null,
        createdAt: now,
        restorationMode,
      };

      // The group disappears with its last tab, so keep what is needed to recreate it
      if (snoozedTab.groupId) {
        snoozedTab.groupInfo = await getGroupInfo(snoozedTab.groupId, groupInfoById);
      }

      // Add windowSnoozeId if this tab is part of a snoozed window
      if (windowSnoozeId) {
        snoozedTab.windowSnoozeId = windowSnoozeId;
      }

      newSnoozedTabs.push(snoozedTab);
    } catch (error) {
      console.error(`Could not find tab with ID ${tabId} to snooze.`, error);
    }
  }

  if (newSnoozedTabs.length === 0) {
    if (leftOpen.length > 0) return { snoozed: [], leftOpen };
    throw new Error('None of the tabs to snooze could be found');
  }

  // Save before closing anything: a failed save must leave the tabs open
  await addSnoozedTabs(newSnoozedTabs);
  await removeTabs(newSnoozedTabs.map(tab => tab.originalTabId));

  console.log(`Snoozed ${newSnoozedTabs.length} tabs until ${new Date(snoozeUntil).toLocaleString()}`);
  return { snoozed: newSnoozedTabs, leftOpen };
}

/**
 * Adds ready-made entries to the snoozed list and schedules their wake-up.
 *
 * Used by snoozeTabs and by backup import. Entries that are already due wake shortly after.
 *
 * @param {object[]} entries - Snoozed tab objects, each with a unique `id`
 *
 * @returns {Promise<void>}
 *
 * @throws {Error} If the list cannot be saved (the entries are not added)
 *
 * @example
 * await addSnoozedTabs([{ id: 'snoozed_1', url: 'https://example.com', snoozeUntil }]);
 */
export async function addSnoozedTabs(entries) {
  await ensureInitialized();
  snoozedTabs = [...snoozedTabs, ...entries];
  try {
    await saveSnoozedTabs();
  } catch (error) {
    const addedIds = new Set(entries.map(tab => tab.id));
    snoozedTabs = snoozedTabs.filter(tab => !addedIds.has(tab.id));
    throw error;
  }
  await syncAlarms();
}

/**
 * Wakes (restores) one or more previously snoozed tabs.
 *
 * Creates new tabs with the stored URLs and metadata, and removes each record from storage
 * once its tab is open. Tabs are restored according to their restorationMode (original
 * window, current window, or new window). Tabs woken together in 'new' mode share one new
 * window. If no browser window is open, a new one is created.
 *
 * A tab that cannot be opened stays snoozed and is returned in `failed`. IDs that are not
 * snoozed, or are already being woken by another call, are ignored.
 *
 * Group membership is restored if the original group still exists. The first tab in
 * the array can optionally be made active (focused) upon restoration.
 *
 * To restore a snoozed window as a window, use WindowService.restoreWindow().
 *
 * @param {string[]} snoozedTabIds - Array of snoozed tab IDs (not chrome tab IDs)
 * @param {object} [options={}] - Wake operation configuration
 * @param {boolean} [options.makeActive=true] - Make the first restored tab active (default: true for better UX)
 * @param {number} [options.targetWindowId] - Override window ID (ignores restorationMode, forces specific window)
 *
 * @returns {Promise<Object>} Wake result
 * @returns {number[]} return.newTabIds - IDs of the newly created chrome tabs
 * @returns {Object[]} return.failed - Tabs that are still snoozed ({ id, url, error })
 * @returns {Object[]} return.woken - Which tab each entry has become ({ id, tabId })
 *
 * @example
 * // Wake specific snoozed tabs
 * const snoozedTabIds = ['snoozed_1234567890_123', 'snoozed_1234567890_456'];
 * const { newTabIds, failed } = await wakeTabs(snoozedTabIds);
 * console.log(`Restored ${newTabIds.length} tabs, ${failed.length} still snoozed`);
 *
 * @example
 * // Wake to specific window (override restorationMode)
 * const windowId = 999;
 * await wakeTabs(snoozedTabIds, { targetWindowId: windowId });
 *
 * @example
 * // Wake without focusing (background restoration)
 * await wakeTabs(snoozedTabIds, { makeActive: false });
 */
export async function wakeTabs(snoozedTabIds, options = {}) {
  const { makeActive = true, targetWindowId } = options; // Default to active for better UX
  const woken = [];
  const newTabIds = [];
  const failed = [];
  let newWindowId = null; // Shared by every tab in this call that needs a new window

  const tabsToWake = await claimForWaking(snoozedTabIds);

  for (const tab of tabsToWake) {
    let newTab;
    try {
      const active = makeActive && newTabIds.length === 0; // Only the first opened tab
      const windowId = targetWindowId || await findRestoreWindowId(tab) || newWindowId;

      if (windowId) {
        newTab = await chrome.tabs.create({
          url: tab.url,
          pinned: tab.pinned || false,
          active,
          windowId,
        });
      } else {
        const newWindow = await createBrowserWindow({ url: tab.url, focused: active });
        newWindowId = newWindow.id;
        newTab = newWindow.tabs[0];
        if (tab.pinned) await pinTab(newTab.id);
      }
    } catch (error) {
      console.error(`Error waking tab ${tab.id}, keeping it snoozed:`, error);
      failed.push({ id: tab.id, url: tab.url, error: error.message });
      await settleWaking([tab], new Map([[tab.id, error.message]]));
      continue;
    }

    newTabIds.push(newTab.id);
    woken.push({ id: tab.id, tabId: newTab.id });
    await settleWaking([tab]);

    // Joining the old group would pull the tab out of the window opened for it
    if (tab.groupId && newTab.windowId !== newWindowId) {
      await restoreTabToGroup(newTab.id, tab.groupId);
    }
  }

  await syncAlarms();
  console.log(`Woke ${newTabIds.length} tabs, ${failed.length} failed.`);
  return { newTabIds, woken, failed };
}

/**
 * Wakes every snoozed tab and window now, whatever its wake-up time.
 *
 * Snoozed windows come back as windows; everything else is woken as individual tabs.
 *
 * @returns {Promise<Object>} Wake result
 * @returns {number} return.windows - Snoozed windows restored
 * @returns {number} return.tabs - Tabs opened, including those in restored windows
 * @returns {Object[]} return.failed - Tabs that are still snoozed ({ id, url, error })
 *
 * @example
 * const { tabs, failed } = await wakeAllSnoozed();
 */
export async function wakeAllSnoozed() {
  return wakeEntries(await getSnoozedTabs());
}

/**
 * Reserves snoozed entries for waking, so no other trigger opens them too.
 *
 * Every claim must be ended with finishWaking() or releaseFromWaking().
 *
 * @param {string[]} snoozedTabIds - Snoozed tab IDs to claim
 *
 * @returns {Promise<object[]>} The claimed entries, without any that are already claimed
 *
 * @example
 * const claimed = await claimForWaking(ids);
 * const failures = await openThem(claimed); // Map of id -> error message
 * await finishWaking(claimed, failures);
 */
export async function claimForWaking(snoozedTabIds) {
  await ensureInitialized();
  const wanted = new Set(snoozedTabIds);
  const claimed = snoozedTabs.filter(tab => wanted.has(tab.id) && !wakingIds.has(tab.id));
  claimed.forEach(tab => wakingIds.add(tab.id));
  return claimed;
}

/**
 * Releases claimed entries: removes the ones that opened and keeps the ones that failed.
 *
 * @param {object[]} claimed - Entries returned by claimForWaking()
 * @param {Map<string,string>} [failures] - Snoozed tab ID -> error message, for tabs that did not open
 *
 * @returns {Promise<void>}
 *
 * @example
 * await finishWaking(claimed, new Map([['snoozed_1', 'No window with id: 5.']]));
 */
export async function finishWaking(claimed, failures = new Map()) {
  await settleWaking(claimed, failures);
  await syncAlarms();
}

/**
 * Releases claimed entries without changing them, when nothing was opened.
 *
 * @param {object[]} claimed - Entries returned by claimForWaking()
 *
 * @returns {Promise<void>}
 *
 * @example
 * await releaseFromWaking(claimed);
 */
export async function releaseFromWaking(claimed) {
  claimed.forEach(tab => wakingIds.delete(tab.id));
  await syncAlarms();
}

/**
 * Retrieves all currently snoozed tabs from storage.
 *
 * Returns a copy of the snoozed tabs array to prevent external mutation of
 * internal state. Each snoozed tab object contains metadata like URL, title,
 * favicon, snoozeUntil timestamp, windowSnoozeId, and restorationMode.
 *
 * @returns {Promise<object[]>} Array of snoozed tab objects (defensive copy)
 *
 * @example
 * // Get all snoozed tabs for display in UI
 * const snoozed = await getSnoozedTabs();
 * snoozed.forEach(tab => {
 *   console.log(`${tab.title} wakes at ${new Date(tab.snoozeUntil)}`);
 * });
 *
 * @example
 * // Filter window snoozes
 * const snoozed = await getSnoozedTabs();
 * const windowSnoozes = snoozed.filter(tab => tab.windowSnoozeId);
 */
export async function getSnoozedTabs() {
  await ensureInitialized();
  return [...snoozedTabs];
}

/**
 * Deletes a snoozed tab entry without restoring it.
 *
 * Removes the snoozed tab record from storage and updates the wake-up alarm.
 * This is used when the user wants to cancel a scheduled wake-up without
 * restoring the tab (e.g., "Delete" button in snoozed tabs UI).
 * To delete a whole snoozed window, use WindowService.deleteSnoozedWindow().
 *
 * @param {string} snoozedTabId - The snoozed tab ID to delete (not chrome tab ID)
 *
 * @returns {Promise<void>}
 *
 * @example
 * // Delete a snoozed tab permanently
 * await deleteSnoozedTab('snoozed_1234567890_123');
 */
export async function deleteSnoozedTab(snoozedTabId) {
  await ensureInitialized();
  const initialLength = snoozedTabs.length;
  snoozedTabs = snoozedTabs.filter(tab => tab.id !== snoozedTabId);
  if (snoozedTabs.length < initialLength) {
    await saveSnoozedTabs();
    await syncAlarms();
    console.log(`Deleted snoozed tab: ${snoozedTabId}`);
  }
}

/**
 * Deletes all snoozed tabs without opening them. The details of snoozed windows are left to the
 * regular cleanup.
 *
 * @returns {Promise<void>}
 *
 * @example
 * await deleteAllSnoozedTabs();
 */
export async function deleteAllSnoozedTabs() {
  await ensureInitialized();
  snoozedTabs = [];
  await saveSnoozedTabs();
  await syncAlarms();
}

/**
 * Updates the wake-up time for a snoozed tab.
 *
 * Changes the snoozeUntil timestamp and updates the wake-up alarm. This is used when the user wants to postpone or advance a scheduled
 * wake-up without canceling and re-snoozing the tab.
 *
 * @param {string} snoozedTabId - The snoozed tab ID to reschedule (not chrome tab ID)
 * @param {number} newSnoozeUntil - New Unix timestamp (milliseconds) for wake-up
 *
 * @returns {Promise<object>} Updated snoozed tab object with new snoozeUntil
 *
 * @throws {Error} If snoozed tab with specified ID is not found
 *
 * @example
 * // Postpone wake-up by 1 hour
 * const snoozedTab = (await getSnoozedTabs())[0];
 * const newTime = snoozedTab.snoozeUntil + (60 * 60 * 1000);
 * await rescheduleSnoozedTab(snoozedTab.id, newTime);
 *
 * @example
 * // Advance wake-up to now (wake immediately)
 * await rescheduleSnoozedTab(snoozedTabId, Date.now());
 */
export async function rescheduleSnoozedTab(snoozedTabId, newSnoozeUntil) {
  if (!Number.isFinite(newSnoozeUntil)) {
    throw new Error('A valid wake-up time is required');
  }
  await ensureInitialized();

  const existing = snoozedTabs.find(tab => tab.id === snoozedTabId);
  if (!existing) {
    throw new Error(`Snoozed tab with ID ${snoozedTabId} not found.`);
  }

  const rescheduled = { ...existing, snoozeUntil: newSnoozeUntil };
  delete rescheduled.wakeError; // A new time starts with a clean slate
  snoozedTabs = snoozedTabs.map(tab => (tab.id === snoozedTabId ? rescheduled : tab));
  await saveSnoozedTabs();
  await syncAlarms();
  console.log(`Rescheduled snoozed tab ${snoozedTabId} to ${new Date(newSnoozeUntil).toLocaleString()}`);
  return { ...rescheduled };
}

/**
 * Handles chrome.alarms events for automatic tab wake-ups.
 *
 * This function should be called from the chrome.alarms.onAlarm listener in the
 * background service worker for every alarm whose name starts with 'snooze_'.
 *
 * An alarm is only a trigger: whichever one fires, everything that is due is woken. The
 * periodic alarm (every 5 minutes while anything is snoozed) catches missed wake-ups,
 * retries tabs that could not be opened, and cleans up orphaned window metadata.
 *
 * @param {object} alarm - Chrome alarm object with name and scheduledTime properties
 *
 * @returns {Promise<void>}
 *
 * @example
 * // In background service worker
 * import * as SnoozeService from './services/execution/SnoozeService.js';
 * import { safeAsyncListener } from './services/utils/listeners.js';
 *
 * chrome.alarms.onAlarm.addListener(safeAsyncListener(async (alarm) => {
 *   if (alarm.name.startsWith('snooze_')) {
 *     await SnoozeService.handleAlarm(alarm);
 *   }
 * }));
 */
export async function handleAlarm(alarm) {
  await ensureInitialized();

  const dueBy = Math.max(Date.now(), alarm.scheduledTime || 0);
  const dueTabs = snoozedTabs.filter(tab => tab.snoozeUntil <= dueBy);
  if (dueTabs.length > 0) {
    console.log(`Waking ${dueTabs.length} due snoozed tabs for alarm: ${alarm.name}`);
    await wakeEntries(dueTabs);
  }

  // Clean up orphaned window metadata (Phase 8.3)
  if (alarm.name === PERIODIC_ALARM_NAME) {
    try {
      await cleanupOrphanedWindowMetadata();
    } catch (error) {
      console.error('Failed to cleanup orphaned window metadata:', error);
    }
  }

  await syncAlarms();
}

// --- Private Helper Functions ---

/**
 * Reads the snoozed list from storage and makes sure its alarms exist.
 */
async function loadSnoozedTabs() {
  const data = await chrome.storage.local.get(SNOOZE_STORAGE_KEY);
  snoozedTabs = data[SNOOZE_STORAGE_KEY] || [];
  console.log(`SnoozeService loaded ${snoozedTabs.length} snoozed tabs.`);
  await syncAlarms();
}

/**
 * Saves the current snoozed tabs array to local storage.
 */
async function saveSnoozedTabs() {
  return chrome.storage.local.set({ [SNOOZE_STORAGE_KEY]: snoozedTabs });
}

/**
 * Makes the alarms match the snoozed list: one for the next wake-up, one periodic check.
 *
 * A tab that is overdue because it could not be opened is left to the periodic check;
 * scheduling it here would retry it in a tight loop.
 */
async function syncAlarms() {
  try {
    const now = Date.now();
    const wakeTimes = snoozedTabs
      .filter(tab => Number.isFinite(tab.snoozeUntil) && !wakingIds.has(tab.id))
      .filter(tab => !(tab.wakeError && tab.snoozeUntil <= now))
      .map(tab => tab.snoozeUntil);

    if (wakeTimes.length > 0) {
      await chrome.alarms.create(NEXT_WAKE_ALARM_NAME, { when: Math.max(now, Math.min(...wakeTimes)) });
    } else {
      await chrome.alarms.clear(NEXT_WAKE_ALARM_NAME);
    }

    if (snoozedTabs.length === 0) {
      await chrome.alarms.clear(PERIODIC_ALARM_NAME);
    } else if (!(await chrome.alarms.get(PERIODIC_ALARM_NAME))) {
      // Only create it when missing: recreating it would restart the 5 minutes each time
      await chrome.alarms.create(PERIODIC_ALARM_NAME, { delayInMinutes: 5, periodInMinutes: 5 });
    }
  } catch (error) {
    console.error('Failed to update snooze alarms:', error);
  }
}

/**
 * Wakes entries the way they were snoozed: windows as windows, the rest as tabs.
 *
 * A window that cannot be created, or that already had tabs fail, falls back to individual
 * tabs. That also stops an unopenable tab from flashing up a new window on every retry.
 */
async function wakeEntries(entries) {
  const result = { windows: 0, tabs: 0, failed: [] };
  const windowSnoozes = new Map(); // windowSnoozeId -> snoozed tab IDs
  const individualIds = [];

  for (const tab of entries) {
    if (tab.windowSnoozeId && !tab.wakeError) {
      if (!windowSnoozes.has(tab.windowSnoozeId)) windowSnoozes.set(tab.windowSnoozeId, []);
      windowSnoozes.get(tab.windowSnoozeId).push(tab.id);
    } else {
      individualIds.push(tab.id);
    }
  }

  for (const [windowSnoozeId, tabIds] of windowSnoozes) {
    try {
      const restored = await restoreWindow(windowSnoozeId);
      result.windows++;
      result.tabs += restored.tabCount;
      result.failed.push(...restored.failed);
    } catch (error) {
      console.error(`Failed to restore window ${windowSnoozeId}, waking its tabs individually:`, error);
      individualIds.push(...tabIds);
    }
  }

  if (individualIds.length > 0) {
    const { newTabIds, failed } = await wakeTabs(individualIds);
    result.tabs += newTabIds.length;
    result.failed.push(...failed);
  }

  return result;
}

/**
 * Applies the outcome of waking to the list and releases the claims.
 * Works on the current list, so tabs snoozed in the meantime are kept.
 */
async function settleWaking(claimed, failures = new Map()) {
  const claimedIds = new Set(claimed.map(tab => tab.id));
  snoozedTabs = snoozedTabs
    .filter(tab => !claimedIds.has(tab.id) || failures.has(tab.id))
    .map(tab => (claimedIds.has(tab.id) ? { ...tab, wakeError: failures.get(tab.id) } : tab));
  claimedIds.forEach(id => wakingIds.delete(id));
  try {
    await saveSnoozedTabs();
  } catch (error) {
    // The tabs are already open and the in-memory list is right; the next save catches up
    console.error('Failed to save the snoozed list after waking tabs:', error);
  }
}

/**
 * Picks the existing window an individual tab should return to.
 *
 * @param {object} tab - Snoozed tab entry
 * @returns {Promise<number|null>} Window ID, or null if the tab needs a new window
 */
async function findRestoreWindowId(tab) {
  // Tabs snoozed before restorationMode existed behave like 'original'
  const mode = tab.restorationMode || 'original';
  if (mode === 'new') return null;
  return findOpenWindow(mode === 'original' ? tab.sourceWindowId : null);
}

/**
 * Pins a tab that is already open. Failing to pin must not count as failing to open.
 */
async function pinTab(tabId) {
  try {
    await chrome.tabs.update(tabId, { pinned: true });
  } catch (error) {
    console.warn(`Could not pin tab ${tabId}:`, error);
  }
}

/**
 * Reads a tab group's appearance, once per group.
 * @param {number} groupId - Chrome tab group ID
 * @param {Map<number,object|null>} cache - Results already read in this operation
 * @returns {Promise<{name: string, color: string, collapsed: boolean}|null>}
 */
async function getGroupInfo(groupId, cache) {
  if (!cache.has(groupId)) {
    try {
      const group = await chrome.tabGroups.get(groupId);
      cache.set(groupId, { name: group.title || '', color: group.color, collapsed: group.collapsed });
    } catch (error) {
      console.warn(`Could not read tab group ${groupId}:`, error);
      cache.set(groupId, null);
    }
  }
  return cache.get(groupId);
}

/**
 * Restores a tab to its original group if the group still exists.
 * @param {number} newTabId - The ID of the newly created tab.
 * @param {number} originalGroupId - The ID of the group to restore to.
 */
async function restoreTabToGroup(newTabId, originalGroupId) {
  try {
    // Check if the group still exists
    await chrome.tabGroups.get(originalGroupId);
    // If it exists, add the tab to it
    await chrome.tabs.group({ tabIds: [newTabId], groupId: originalGroupId });
  } catch (error) {
    // Group likely doesn't exist anymore, which is fine.
    console.log(`Could not restore tab ${newTabId} to group ${originalGroupId}. Group may no longer exist.`);
  }
}

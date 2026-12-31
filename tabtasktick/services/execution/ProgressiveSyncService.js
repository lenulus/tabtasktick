/**
 * @file ProgressiveSyncService - Real-time collection synchronization
 *
 * @description
 * ProgressiveSyncService keeps open collections in sync with their windows as users work.
 *
 * How it works:
 * - Chrome events only say that something in a window has changed. They start a timer; when it
 *   fires, the saved collection is compared with the window as it is then, and the differences
 *   are saved in one transaction. Events can therefore arrive late, twice or in any order
 * - The timer is never restarted, so a page that keeps changing its title cannot hold up saving.
 *   A change is saved after syncDebounceMs at the latest
 * - What to do is decided on what is stored at that moment: the collection must still be open in
 *   that window and have tracking turned on. The settings cache only avoids lookups per event
 * - Closing a window saves nothing: the collection keeps the tabs that it had before
 *
 * Architecture:
 * - Layer: Execution Service
 * - Dependencies: WindowService, CollectionService (default settings), collectionWindow,
 *   storage-queries.js, Chrome APIs
 * - Used By: background-integrated.js, ExportImportService
 * - Storage: IndexedDB (via storage-queries.js)
 *
 * @module services/execution/ProgressiveSyncService
 *
 * @example
 * // Follow a collection that was just opened or saved
 * import * as ProgressiveSyncService from './services/execution/ProgressiveSyncService.js';
 *
 * await ProgressiveSyncService.trackCollection('col_123');
 *
 * @example
 * // Save pending changes now
 * await ProgressiveSyncService.flush();
 *
 * @example
 * // Get sync status for collection
 * const status = ProgressiveSyncService.getSyncStatus('col_123');
 * console.log(status.lastSyncTime);
 * console.log(status.pendingChanges);
 */

import {
  getCollection,
  getCollectionsByIndex,
  getAllCollections,
  getCompleteCollection,
  changeCollection,
  changeCompleteCollection
} from '../utils/storage-queries.js';
import { compareWithWindow, findRestoredWindow } from '../utils/collectionWindow.js';
import { safeAsyncListener } from '../utils/listeners.js';
import { createSerialQueue } from '../utils/serialQueue.js';
import { DEFAULT_TRACKING_SETTINGS } from './CollectionService.js';
import * as WindowService from './WindowService.js';
import { getSnoozedTabs } from './SnoozeService.js';

// ============================================================================
// STATE MANAGEMENT
// ============================================================================

/**
 * Service state. All of it is lost when the service worker stops, and rebuilt by initialize().
 * - initialized: Whether the settings cache has been loaded
 * - settingsCache: Map of collectionId → settings and windowId of open collections
 * - pendingChanges: Map of collectionId → changes seen since the last sync (key → change)
 * - syncTimers: Map of collectionId → timer of the next sync
 * - lastSyncTimes: Map of collectionId → time of the last sync
 * - closingWindows: Windows that Chrome is closing. Their tabs go one after another. Chrome only
 *   starts with that when no page asks the user to stay, so there is no way back
 * - windowsPutAway: Windows that the user is closing from a page of the extension
 * - movedTabs: Map of Chrome tab id → saved tab that was deleted because its tab moved to another
 *   window. It has the note of the user, which goes with the tab. Also in chrome.storage.session
 * - logBuffer: Ring buffer for recent logs (for debugging)
 */
const state = {
  initialized: false,
  settingsCache: new Map(),
  pendingChanges: new Map(),
  syncTimers: new Map(),
  lastSyncTimes: new Map(),
  closingWindows: new Set(),
  windowsPutAway: new Set(),
  movedTabs: new Map(),
  logBuffer: []
};

/**
 * Loading of the settings cache, shared by all events that arrive while it runs
 */
let initialization = null;

/**
 * Syncs run one at a time, so each one compares with what the one before it has saved
 */
const inTurn = createSerialQueue();

const MOVED_TABS_KEY = 'movedCollectionTabs';

/**
 * Ids of collections that were open when Chrome was closed, and whose window is not back yet. In
 * chrome.storage.session
 */
const LOST_COLLECTIONS_KEY = 'lostCollections';

/**
 * How long Chrome may take to close all of its windows when it is quit
 */
const QUIT_DURATION_MS = 10000;

/**
 * How long a new window has time to get its tabs before they are looked at
 */
const RESTORED_TABS_DELAY_MS = 1000;

/**
 * Maximum number of log entries to keep in buffer
 */
const MAX_LOG_BUFFER_SIZE = 1000;

/**
 * Logs a message and adds it to the buffer for retrieval
 */
function logAndBuffer(level, message, data) {
  const timestamp = new Date().toISOString();
  const logEntry = {
    timestamp,
    level,
    message,
    data: data || null
  };

  // Add to buffer
  state.logBuffer.push(logEntry);

  // Trim buffer if too large
  if (state.logBuffer.length > MAX_LOG_BUFFER_SIZE) {
    state.logBuffer.shift();
  }

  // Also log to console
  const fullMessage = `[ProgressiveSyncService] ${message}`;
  if (level === 'error') {
    console.error(fullMessage, data || '');
  } else if (level === 'warn') {
    console.warn(fullMessage, data || '');
  } else if (level === 'debug') {
    console.debug(fullMessage, data || '');
  } else {
    console.log(fullMessage, data || '');
  }
}

// ============================================================================
// INITIALIZATION
// ============================================================================

/**
 * Loads the settings of all open collections, and syncs those that are tracked to catch up on
 * changes made while the service worker was stopped.
 *
 * Every event handler calls this first, so calling it on startup is optional. Only the first
 * call after a service worker start does something; the others wait for it.
 *
 * @returns {Promise<void>}
 * @throws {Error} If the collections cannot be read (the next call tries again)
 */
export async function initialize() {
  initialization ??= loadSettingsCache()
    .then(() => {
      state.initialized = true;
      for (const collectionId of state.settingsCache.keys()) {
        if (shouldTrack(collectionId)) scheduleSync(collectionId);
      }
    })
    .catch(error => {
      initialization = null;
      logAndBuffer('error', 'Failed to load settings cache:', error);
      throw error;
    });

  return initialization;
}

/**
 * Loads settings cache for all active collections.
 *
 * @returns {Promise<void>}
 */
async function loadSettingsCache() {
  const activeCollections = await getCollectionsByIndex('isActive', true);
  const { [MOVED_TABS_KEY]: movedTabs = [] } = await chrome.storage.session.get(MOVED_TABS_KEY);
  state.movedTabs = new Map(movedTabs);

  state.settingsCache.clear();
  activeCollections.forEach(cacheSettings);
  logAndBuffer('info', `Loaded settings for ${activeCollections.length} active collections`);
}

/**
 * Remembers the settings of an open collection.
 *
 * A window has one collection at most, so another one that was cached for it is forgotten.
 *
 * @param {Object} collection - Collection record
 */
function cacheSettings(collection) {
  for (const collectionId of cachedCollectionsOf(collection.windowId)) {
    if (collectionId !== collection.id) forget(collectionId);
  }

  state.settingsCache.set(collection.id, {
    ...DEFAULT_TRACKING_SETTINGS,
    ...collection.settings,
    windowId: collection.windowId
  });
  if (!state.lastSyncTimes.has(collection.id)) {
    state.lastSyncTimes.set(collection.id, Date.now());
  }
}

/**
 * Lists the cached collections of a window. That is one at most, except while it changes.
 *
 * @param {number} windowId - Chrome window ID
 * @returns {string[]} Collection IDs
 */
function cachedCollectionsOf(windowId) {
  return [...state.settingsCache.keys()].filter(id => state.settingsCache.get(id).windowId === windowId);
}

/**
 * Drops everything that is known about a collection, including its pending changes.
 *
 * @param {string} collectionId - Collection ID
 */
function forget(collectionId) {
  clearPending(collectionId);
  state.settingsCache.delete(collectionId);
  state.lastSyncTimes.delete(collectionId);
}

// ============================================================================
// CHROME EVENTS
// ============================================================================

/**
 * Registers Chrome event listeners.
 *
 * MANIFEST V3: this runs when the module loads, not in initialize(). Chrome starts a stopped
 * service worker for an event only if the listener is registered at top level.
 */
function registerEventListeners() {
  const listen = handler => safeAsyncListener(async (...args) => {
    await initialize();
    await handler(...args);
  });

  const tabChanged = listen((windowId, tabId, type) => recordChange(windowId, `tab_${tabId}`, { type, tabId }));
  const groupChanged = listen((group, type) => recordChange(group.windowId, `group_${group.id}`, { type, groupId: group.id }));

  chrome.tabs.onCreated.addListener(tab => tabChanged(tab.windowId, tab.id, 'tab_created'));
  chrome.tabs.onMoved.addListener((tabId, { windowId }) => tabChanged(windowId, tabId, 'tab_moved'));
  chrome.tabs.onAttached.addListener((tabId, { newWindowId }) => tabChanged(newWindowId, tabId, 'tab_attached'));
  chrome.tabs.onDetached.addListener((tabId, { oldWindowId }) => tabChanged(oldWindowId, tabId, 'tab_detached'));

  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (isSavedDetail(changeInfo)) tabChanged(tab.windowId, tabId, 'tab_updated');
  });

  chrome.tabs.onRemoved.addListener((tabId, { windowId, isWindowClosing }) => {
    // Noted before anything else, so that a sync that is running sees it
    if (isWindowClosing) state.closingWindows.add(windowId);
    else tabChanged(windowId, tabId, 'tab_removed');
  });

  chrome.tabs.onReplaced.addListener(listen(handleTabReplaced));

  chrome.tabGroups.onCreated.addListener(group => groupChanged(group, 'group_created'));
  chrome.tabGroups.onUpdated.addListener(group => groupChanged(group, 'group_updated'));
  chrome.tabGroups.onMoved.addListener(group => groupChanged(group, 'group_moved'));
  chrome.tabGroups.onRemoved.addListener(group => groupChanged(group, 'group_removed'));

  chrome.windows.onCreated.addListener(listen(handleWindowCreated));
  chrome.windows.onRemoved.addListener(listen(handleWindowRemoved));
}

/**
 * Checks whether a tab update concerns something that a collection saves.
 *
 * Title and favicon are only final once the page has loaded, so that counts as well.
 */
function isSavedDetail({ url, title, favIconUrl, pinned, groupId, status }) {
  return Boolean(url || title || favIconUrl || status === 'complete') || pinned !== undefined || groupId !== undefined;
}

/**
 * Notes a change in a window and plans the sync that will save it.
 *
 * @param {number} windowId - Window in which something changed
 * @param {string} key - What changed. Repeated changes of the same thing count as one
 * @param {Object} change - Description for diagnostics
 */
async function recordChange(windowId, key, change) {
  const collectionId = await findCollectionByWindowId(windowId);
  if (!collectionId || !shouldTrack(collectionId)) return;

  if (!state.pendingChanges.has(collectionId)) {
    state.pendingChanges.set(collectionId, new Map());
  }
  state.pendingChanges.get(collectionId).set(key, change);
  scheduleSync(collectionId);
}

/**
 * Handles tab replaced event: Chrome gives a tab a new id when it is suspended.
 *
 * The saved tab takes over the id at once, whether or not tracking is turned on. By the time of
 * the next sync the tab may show another page, and nothing would tell that it is the same tab.
 *
 * @param {number} addedTabId - New ID of the tab
 * @param {number} removedTabId - Its ID until now
 */
async function handleTabReplaced(addedTabId, removedTabId) {
  if (state.movedTabs.has(removedTabId)) {
    state.movedTabs.set(addedTabId, state.movedTabs.get(removedTabId));
    await forgetMovedTabs([removedTabId]);
  }

  const { windowId } = await chrome.tabs.get(addedTabId);
  const collectionId = await findCollectionByWindowId(windowId);
  if (!collectionId) return;

  await inTurn(() => changeCompleteCollection(collectionId, ({ tabs }) => ({
    savedTabs: tabs.filter(tab => tab.tabId === removedTabId).map(tab => ({ ...tab, tabId: addedTabId }))
  })));
}

/** Handles window created event: after a crash, Chrome opens the windows again when the user asks for it */
async function handleWindowCreated() {
  if ((await getLostCollections()).length === 0) return;

  await new Promise(resolve => setTimeout(resolve, RESTORED_TABS_DELAY_MS));
  await inTurn(connectLostCollections);
}

/** Handles window removed event */
async function handleWindowRemoved(windowId) {
  await releaseWindow(windowId, { windowClosed: !state.windowsPutAway.delete(windowId) });
  state.closingWindows.delete(windowId);
}

/**
 * Finds the collection that is open in a window.
 *
 * Checks settings cache first (fast), falls back to IndexedDB for a collection that was opened
 * without trackCollection() being called.
 *
 * @param {number} windowId - Chrome window ID
 * @returns {Promise<string|null>} Collection ID or null
 */
async function findCollectionByWindowId(windowId) {
  const [cachedId] = cachedCollectionsOf(windowId);
  if (cachedId) return cachedId;

  const activeCollections = await getCollectionsByIndex('isActive', true);
  const collection = activeCollections.find(c => c.windowId === windowId);
  if (!collection) return null;

  cacheSettings(collection);
  return collection.id;
}

/**
 * Checks if a collection is open and has tracking turned on, as far as is known.
 *
 * @param {string} collectionId - Collection ID
 * @returns {boolean} Whether to track this collection
 */
function shouldTrack(collectionId) {
  return state.settingsCache.get(collectionId)?.trackingEnabled === true;
}

// ============================================================================
// SYNC
// ============================================================================

/**
 * Plans a sync, unless one is planned already.
 *
 * @param {string} collectionId - Collection ID, must be in the settings cache
 */
function scheduleSync(collectionId) {
  if (state.syncTimers.has(collectionId)) return;

  state.syncTimers.set(collectionId, setTimeout(() => {
    syncIfTracked(collectionId).catch(() => {}); // Logged there; the next change tries again
  }, state.settingsCache.get(collectionId).syncDebounceMs));
}

/**
 * Forgets the planned sync of a collection and the changes that it was for.
 */
function clearPending(collectionId) {
  clearTimeout(state.syncTimers.get(collectionId));
  state.syncTimers.delete(collectionId);
  state.pendingChanges.delete(collectionId);
}

/**
 * Saves pending changes now instead of after the delay.
 *
 * @param {string} [collectionId] - Collection ID to flush (flushes all if omitted)
 * @returns {Promise<void>}
 */
export async function flush(collectionId) {
  const collectionIds = [...state.syncTimers.keys()].filter(id => !collectionId || id === collectionId);
  await Promise.all(collectionIds.map(syncIfTracked));
  await inTurn(() => {}); // A sync may have been running already
}

/**
 * Syncs a collection if it has tracking turned on.
 */
function syncIfTracked(collectionId) {
  return inTurn(() => syncNow(collectionId, { onlyIfTracked: true }));
}

/**
 * Syncs a collection from the actual Chrome window state.
 *
 * Saves the window as it is now, whether or not tracking is turned on. Use this to refresh a
 * collection when the user asks for it.
 *
 * @param {string} collectionId - Collection ID to sync
 * @returns {Promise<Object>} Sync result with counts
 * @returns {boolean} return.success
 * @returns {string} [return.reason] - Why nothing was synced
 * @returns {number} return.tabsAdded
 * @returns {number} return.tabsRemoved
 * @returns {number} return.tabsUpdated
 * @returns {number} return.foldersAdded
 * @returns {number} return.foldersRemoved
 * @throws {Error} If the collection does not exist or cannot be saved
 */
export async function syncCollectionFromWindow(collectionId) {
  return inTurn(() => syncNow(collectionId, { onlyIfTracked: false }));
}

async function syncNow(collectionId, { onlyIfTracked }) {
  // From here on, a new change plans the next sync
  clearPending(collectionId);

  try {
    const collection = await getCollection(collectionId);
    if (!collection) {
      forget(collectionId);
      if (onlyIfTracked) return syncResult('Collection was deleted');
      throw new Error(`Collection ${collectionId} not found`);
    }

    const { windowId } = collection;
    if (!collection.isActive || !windowId) {
      forget(collectionId);
      return syncResult('Collection is not active or has no associated window');
    }

    if (!await WindowService.windowExists(windowId)) {
      logAndBuffer('warn', `Window ${windowId} no longer exists for collection ${collectionId}, unbinding`);
      await WindowService.unbindCollectionFromWindow(collectionId, { windowClosed: !state.windowsPutAway.has(windowId) });
      forget(collectionId);
      return syncResult('Window no longer exists - collection unbound');
    }

    cacheSettings(collection);
    if (onlyIfTracked && !shouldTrack(collectionId)) {
      return syncResult('Tracking is turned off');
    }

    const [chromeTabs, chromeGroups, snoozedTabs] = await Promise.all([
      chrome.tabs.query({ windowId }),
      chrome.tabGroups.query({ windowId }),
      getSnoozedTabs()
    ]);
    const snoozedTabIds = new Set(snoozedTabs.map(tab => tab.originalTabId));
    const { movedTabs } = state;

    let result = null;
    let deletedTabs = [];
    await changeCompleteCollection(collectionId, ({ collection: stored, folders, tabs }) => {
      // A window that is closing has lost some of its tabs already. They must stay saved
      const isClosing = chromeTabs.length === 0 || state.closingWindows.has(windowId);
      if (isClosing || stored.windowId !== windowId) return null;

      const changes = compareWithWindow({ collectionId, folders, tabs, chromeTabs, chromeGroups, snoozedTabIds, movedTabs });
      result = syncResult(null, changes);
      ({ deletedTabs } = changes);
      return toStoredChanges(stored, changes);
    });

    if (!result) return syncResult('Window is being closed');

    await forgetMovedTabs(chromeTabs.map(tab => tab.id)); // They have been saved with what they had
    await rememberMovedTabs(deletedTabs.filter(tab => tab.note));

    state.lastSyncTimes.set(collectionId, Date.now());
    logAndBuffer('info', `Synced collection ${collectionId}`, result);
    return result;
  } catch (error) {
    logAndBuffer('error', `Sync failed for ${collectionId}:`, error);
    throw error;
  }
}

/**
 * Keeps the saved tabs whose tabs are open in another window now, in case they come back or that
 * window has a collection as well.
 */
async function rememberMovedTabs(deletedTabs) {
  for (const saved of deletedTabs) {
    const chromeTab = await chrome.tabs.get(saved.tabId).catch(() => null); // Closed
    if (!chromeTab) continue;
    state.movedTabs.set(saved.tabId, saved);
    // The collection of that window may have been synced already
    await recordChange(chromeTab.windowId, `tab_${saved.tabId}`, { type: 'tab_moved', tabId: saved.tabId });
  }
  if (deletedTabs.length > 0) await saveMovedTabs();
}

async function forgetMovedTabs(tabIds) {
  const wasRemembered = tabIds.filter(id => state.movedTabs.delete(id)).length > 0;
  if (wasRemembered) await saveMovedTabs();
}

function saveMovedTabs() {
  return chrome.storage.session.set({ [MOVED_TABS_KEY]: [...state.movedTabs] });
}

/**
 * Translates the differences with a window into changes to the stored records.
 */
function toStoredChanges(collection, changes) {
  const { tabCount, folderCount } = changes;
  const hasNewCounts = collection.metadata.tabCount !== tabCount || collection.metadata.folderCount !== folderCount;

  return {
    collection: hasNewCounts
      ? { ...collection, metadata: { ...collection.metadata, tabCount, folderCount } }
      : undefined,
    savedFolders: [...changes.addedFolders, ...changes.changedFolders],
    savedTabs: [...changes.addedTabs, ...changes.changedTabs],
    deletedFolderIds: changes.deletedFolderIds,
    deletedTabIds: changes.deletedTabs.map(tab => tab.id)
  };
}

function syncResult(reason, changes) {
  return {
    success: !reason,
    ...(reason && { reason }),
    tabsAdded: changes?.addedTabs.length ?? 0,
    tabsRemoved: changes?.deletedTabs.length ?? 0,
    tabsUpdated: changes?.changedTabs.length ?? 0,
    foldersAdded: changes?.addedFolders.length ?? 0,
    foldersRemoved: changes?.deletedFolderIds.length ?? 0
  };
}

// ============================================================================
// PUBLIC API
// ============================================================================

/**
 * Gets sync status for a collection.
 *
 * Returns:
 * - lastSyncTime: Timestamp of last sync, or of when tracking began
 * - pendingChanges: Number of changes that are not saved yet
 *
 * @param {string} collectionId - Collection ID
 * @returns {Object} Sync status
 */
export function getSyncStatus(collectionId) {
  return {
    lastSyncTime: state.lastSyncTimes.get(collectionId) ?? null,
    pendingChanges: state.pendingChanges.get(collectionId)?.size ?? 0
  };
}

/**
 * Closes a window. If a collection is open in it, the collection keeps the tabs that are open now.
 *
 * Changes are saved with a delay, and a window that was closed cannot be read any more. So this saves
 * first, and does not close the window if that fails.
 *
 * @param {number} windowId - Chrome window ID
 * @param {Object} [options]
 * @param {Object} [options.closedBy] - Why, for the list of closed tabs (see ClosedTabsService.expectClosing).
 *   Tabs that are saved in the collection are not on that list
 * @returns {Promise<Object>} Result
 * @returns {boolean} return.success - Whether the window was closed
 * @returns {string} [return.error] - Why not
 */
export async function closeWindow(windowId, { closedBy } = {}) {
  let isSaved = false;
  try {
    await initialize();
    const collectionId = await findCollectionByWindowId(windowId);
    if (collectionId) {
      await syncIfTracked(collectionId);
      isSaved = shouldTrack(collectionId);
    }
  } catch (error) {
    return { success: false, error: error.message };
  }
  state.windowsPutAway.add(windowId);
  const result = await WindowService.closeWindow(windowId, { closedBy: isSaved ? undefined : closedBy });
  if (!result.success) state.windowsPutAway.delete(windowId);
  return result;
}

/**
 * Applies the stored settings of a collection.
 *
 * Call this after collection settings were changed, or after a collection was opened or closed.
 * If tracking is on, the collection is synced to catch up with its window.
 *
 * @param {string} collectionId - Collection ID
 * @returns {Promise<void>}
 * @throws {Error} If collection not found
 */
export async function refreshSettings(collectionId) {
  const collection = await getCollection(collectionId);
  if (!collection) {
    throw new Error(`Collection not found: ${collectionId}`);
  }

  if (!collection.isActive) {
    forget(collectionId);
    return;
  }

  cacheSettings(collection);
  clearPending(collectionId); // The delay may have changed
  if (shouldTrack(collectionId)) scheduleSync(collectionId);
}

/**
 * Adds a new active collection to tracking.
 *
 * Called when a collection is activated (bound to window).
 *
 * @param {string} collectionId - Collection ID
 * @returns {Promise<void>}
 */
export async function trackCollection(collectionId) {
  await refreshSettings(collectionId);
  logAndBuffer('info', `Now tracking collection ${collectionId}`);
}

/**
 * Removes a collection from tracking.
 *
 * Called when a collection is deleted, so changes that are not saved yet are dropped.
 *
 * @param {string} collectionId - Collection ID
 * @returns {Promise<void>}
 */
export async function untrackCollection(collectionId) {
  forget(collectionId);
  logAndBuffer('info', `Stopped tracking collection ${collectionId}`);
}

/**
 * Ends the connection between a window and its collection, which stays saved as it is.
 *
 * Changes that are waiting to be saved are dropped: when a window closes, they include the tabs
 * that were closed along with it. Call this before closing the tabs of a window that stays open
 * for something else.
 *
 * @param {number} windowId - Chrome window ID
 * @param {Object} [options] - As for CollectionService.unbindFromWindow
 * @returns {Promise<void>}
 */
export async function releaseWindow(windowId, options) {
  const activeCollections = await getCollectionsByIndex('isActive', true);
  for (const { id } of activeCollections.filter(c => c.windowId === windowId)) {
    logAndBuffer('info', `Window ${windowId} is no longer used by collection ${id}, which is saved`);
    await WindowService.unbindCollectionFromWindow(id, options);
  }
  cachedCollectionsOf(windowId).forEach(forget);
}

/**
 * Connects the collections that were open when Chrome was closed with the windows that Chrome has
 * opened again. Call this when Chrome has started, before the collections without a window are
 * closed (WindowService.rebuildCollectionCache).
 *
 * Chrome does not say that a window is an old one, and gives it a new id. Without this, changes
 * in it would not be saved any more, and opening the collection would open its tabs twice.
 *
 * @returns {Promise<void>}
 */
export async function connectRestoredWindows() {
  const [collections, windows] = await Promise.all([getAllCollections(), chrome.windows.getAll()]);
  const openWindowIds = new Set(windows.map(({ id }) => id));
  const withoutWindow = collections.filter(({ isActive, windowId }) => isActive && !openWindowIds.has(windowId));

  // When Chrome is quit, it may or may not tell that its windows were closed before it ends the
  // service worker, and it does not say that it is being quit. So the last ones count
  const closed = collections.filter(({ windowClosedAt }) => windowClosedAt);
  const lastClosedAt = Math.max(...closed.map(({ windowClosedAt }) => windowClosedAt));
  const closedLast = closed.filter(({ windowClosedAt }) => lastClosedAt - windowClosedAt < QUIT_DURATION_MS);

  const lost = [...withoutWindow, ...closedLast].map(({ id }) => id);
  if (lost.length === 0) return;

  await chrome.storage.session.set({ [LOST_COLLECTIONS_KEY]: lost });
  for (const { id } of closed) {
    await changeCollection(id, collection => ({ ...collection, windowClosedAt: undefined }));
  }
  await inTurn(connectLostCollections);
}

async function getLostCollections() {
  const { [LOST_COLLECTIONS_KEY]: lost = [] } = await chrome.storage.session.get(LOST_COLLECTIONS_KEY);
  return lost;
}

async function connectLostCollections() {
  const [lost, chromeTabs, activeCollections] = await Promise.all([
    getLostCollections(),
    chrome.tabs.query({}),
    getCollectionsByIndex('isActive', true)
  ]);
  const openWindowIds = new Set(chromeTabs.map(({ windowId }) => windowId));
  const takenWindowIds = new Set(activeCollections.map(({ windowId }) => windowId));
  const stillLost = [];

  for (const id of lost) {
    const collection = await getCompleteCollection(id);
    if (!collection || openWindowIds.has(collection.windowId)) continue; // Deleted, or opened by the user

    const restored = findRestoredWindow(collection.tabs, chromeTabs.filter(tab => !takenWindowIds.has(tab.windowId)));
    if (!restored) {
      stillLost.push(id);
      continue;
    }
    logAndBuffer('info', `Window ${restored.windowId} has the tabs of collection ${id} from before the restart`);
    await WindowService.bindCollectionToWindow(id, restored.windowId, { tabIds: restored.tabIds });
    takenWindowIds.add(restored.windowId);
    await trackCollection(id);
  }
  await chrome.storage.session.set({ [LOST_COLLECTIONS_KEY]: stillLost });
}

// ============================================================================
// DIAGNOSTIC/DEBUG METHODS
// ============================================================================

/**
 * Check if service is initialized.
 * @returns {boolean} Whether service is initialized
 */
export function isInitialized() {
  return state.initialized;
}

/**
 * Get current settings cache (for diagnostics).
 * @returns {Object} Settings cache as plain object
 */
export function getSettingsCache() {
  return Object.fromEntries(state.settingsCache);
}

/**
 * Get changes that are not saved yet (for diagnostics).
 * @returns {Object} Collection ID → array of changes
 */
export function getPendingChanges() {
  return Object.fromEntries(
    [...state.pendingChanges].map(([collectionId, changes]) => [collectionId, [...changes.values()]])
  );
}

/**
 * Get recent logs from buffer (for diagnostics).
 * @param {number} limit - Maximum number of logs to return (default: all)
 * @returns {Array} Array of log entries
 */
export function getRecentLogs(limit) {
  if (limit && limit > 0) {
    return state.logBuffer.slice(-limit);
  }
  return [...state.logBuffer];
}

/**
 * Clear the log buffer.
 */
export function clearLogs() {
  state.logBuffer = [];
}

/**
 * Refresh settings cache for all active collections.
 *
 * Waits for a sync that is running, as that would put the settings it has read before back in.
 *
 * @returns {Promise<void>}
 */
export async function refreshAllSettings() {
  await inTurn(loadSettingsCache);
}

/**
 * Get comprehensive sync info for a collection (for diagnostics).
 * @param {string} collectionId - Collection ID
 * @returns {Promise<Object>} Diagnostic information
 */
export async function getCollectionSyncInfo(collectionId) {
  const collection = await getCollection(collectionId);
  if (!collection) {
    return {
      error: 'Collection not found',
      collectionId
    };
  }

  return {
    collection: {
      id: collection.id,
      name: collection.name,
      windowId: collection.windowId,
      isActive: collection.isActive,
      settings: collection.settings
    },
    cached: state.settingsCache.get(collectionId) || null,
    shouldTrack: shouldTrack(collectionId),
    syncStatus: getSyncStatus(collectionId),
    pendingChanges: getPendingChanges()[collectionId] || [],
    hasFlushTimer: state.syncTimers.has(collectionId),
    // Debug info
    debug: {
      cacheSize: state.settingsCache.size,
      cacheKeys: Array.from(state.settingsCache.keys()),
      hasKey: state.settingsCache.has(collectionId),
      idType: typeof collectionId,
      idLength: collectionId.length
    }
  };
}

registerEventListeners();

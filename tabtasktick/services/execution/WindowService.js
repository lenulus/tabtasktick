/**
 * @file WindowService - Window-level operations and coordination
 *
 * @description
 * The WindowService coordinates window-level operations by orchestrating multiple
 * services to handle complex workflows like window snoozing, restoration, and
 * deduplication. It maintains window metadata for preservation across snooze/restore
 * cycles and delegates execution to specialized services.
 *
 * Window creation is shared with backup import and collections through
 * utils/windowCreation. This service stores minimal window metadata separately
 * (position, size, state) while delegating tab-level operations to SnoozeService and
 * deduplication to DeduplicationOrchestrator.
 *
 * The service handles graceful degradation when metadata is missing and implements
 * cleanup routines to prevent orphaned data from accumulating in storage.
 *
 * @module services/execution/WindowService
 *
 * @architecture
 * - Layer: Execution Service (Orchestrator)
 * - Dependencies:
 *   - windowCreation (window, tab and group creation)
 *   - SnoozeService (tab-level snoozing and wake operations)
 *   - SelectionService (window-scoped tab filtering)
 *   - DeduplicationOrchestrator (window-scoped duplicate removal)
 * - Used By: SnoozeService (waking snoozed windows), executeSnoozeOperations, background
 *   context menus, message handlers
 * - Storage: chrome.storage.local (windowMetadata - separate from snoozed tabs)
 *
 * @example
 * // Snooze entire window
 * import * as WindowService from './services/execution/WindowService.js';
 *
 * const windowId = 123;
 * const duration = 3 * 60 * 60 * 1000; // 3 hours
 * const result = await WindowService.snoozeWindow(windowId, duration);
 * console.log(`Snoozed ${result.tabCount} tabs`);
 *
 * @example
 * // Restore snoozed window
 * const snoozeId = 'window_snooze_1234567890_123';
 * const result = await WindowService.restoreWindow(snoozeId);
 * console.log(`Restored ${result.tabCount} tabs to new window`);
 */

import { createWindowWithTabsAndGroups } from '../utils/windowCreation.js';
import {
  snoozeTabs,
  getSnoozedTabs,
  deleteSnoozedTab,
  claimForWaking,
  finishWaking,
  releaseFromWaking
} from './SnoozeService.js';
import { selectTabs } from '../selection/selectTabs.js';
import { deduplicateWindow as deduplicateWindowOrchestrator } from './DeduplicationOrchestrator.js';
import * as CollectionService from './CollectionService.js';
import { expectClosing } from './ClosedTabsService.js';
import { selectCollections } from '../selection/selectCollections.js';
import { getCollection } from '../utils/storage-queries.js';

// Storage keys
const WINDOW_METADATA_KEY = 'windowMetadata';

// How long cleanup leaves new metadata alone. It is written just before the window's tabs
// are snoozed, so for a moment it looks orphaned.
const METADATA_GRACE_PERIOD_MS = 60 * 1000;

// Metadata changes run one at a time: each is a read followed by a write of the whole object
let metadataUpdates = Promise.resolve();

// Collection cache (windowId → collectionId mapping)
// Used for fast lookups of collection-window bindings
const collectionCache = new Map();

/**
 * Retrieves all browser windows with their populated tab lists.
 *
 * Uses chrome.windows.getAll with populate:true to fetch complete window data
 * including all tabs, groups, and window properties in a single call.
 *
 * @returns {Promise<chrome.windows.Window[]>} Array of window objects with tabs
 *
 * @example
 * // Get all windows and count total tabs
 * const windows = await getAllWindows();
 * const totalTabs = windows.reduce((sum, w) => sum + w.tabs.length, 0);
 * console.log(`${windows.length} windows with ${totalTabs} total tabs`);
 */
export async function getAllWindows() {
  const windows = await chrome.windows.getAll({ populate: true });
  return windows;
}

/**
 * Retrieves metadata for a specific window.
 *
 * Fetches window properties needed for restoration: position (left/top),
 * size (width/height), state (normal/maximized/minimized), type, focus state,
 * and incognito mode. Used when snoozing windows to preserve visual layout.
 *
 * @param {number} windowId - Chrome window ID
 *
 * @returns {Promise<Object>} Window metadata object with properties
 * @returns {number} return.id - Window ID
 * @returns {number} return.left - X position on screen
 * @returns {number} return.top - Y position on screen
 * @returns {number} return.width - Window width in pixels
 * @returns {number} return.height - Window height in pixels
 * @returns {string} return.state - Window state (normal/maximized/minimized/fullscreen)
 * @returns {string} return.type - Window type (normal/popup/panel/app/devtools)
 * @returns {boolean} return.focused - Whether window has focus
 * @returns {boolean} return.incognito - Whether window is incognito
 *
 * @throws {Error} If window with specified ID does not exist
 *
 * @example
 * // Get window metadata before snoozing
 * const metadata = await getWindowMetadata(123);
 * console.log(`Window at ${metadata.left},${metadata.top} size ${metadata.width}x${metadata.height}`);
 */
export async function getWindowMetadata(windowId) {
  const window = await chrome.windows.get(windowId);
  return {
    id: windowId,
    left: window.left,
    top: window.top,
    width: window.width,
    height: window.height,
    state: window.state,
    type: window.type,
    focused: window.focused,
    incognito: window.incognito
  };
}

/**
 * Applies a change to the stored window metadata.
 * @param {function(Object): boolean|void} change - Edits the metadata; return false to skip saving
 */
function updateWindowMetadata(change) {
  const update = metadataUpdates.then(async () => {
    const stored = await chrome.storage.local.get(WINDOW_METADATA_KEY);
    const allMetadata = stored[WINDOW_METADATA_KEY] || {};
    if (change(allMetadata) !== false) {
      await chrome.storage.local.set({ [WINDOW_METADATA_KEY]: allMetadata });
    }
  });
  metadataUpdates = update.catch(() => {}); // A failed update must not block later ones
  return update;
}

/**
 * Store window metadata for later restoration
 */
async function storeWindowMetadata(metadata) {
  await updateWindowMetadata(allMetadata => {
    allMetadata[metadata.snoozeId] = metadata;
  });
}

/**
 * Retrieve stored window metadata
 */
async function retrieveWindowMetadata(snoozeId) {
  const stored = await chrome.storage.local.get(WINDOW_METADATA_KEY);
  const allMetadata = stored[WINDOW_METADATA_KEY] || {};
  return allMetadata[snoozeId];
}

/**
 * Delete window metadata after restoration
 */
async function deleteWindowMetadata(snoozeId) {
  await updateWindowMetadata(allMetadata => {
    if (!(snoozeId in allMetadata)) return false;
    delete allMetadata[snoozeId];
    return true;
  });
}

/**
 * Cleans up orphaned window metadata that has no corresponding snoozed tabs.
 *
 * Periodically called by SnoozeService to prevent metadata accumulation from edge
 * cases like manual tab deletion, extension crashes, or partial restore failures.
 * Identifies window snooze IDs that have no associated tabs and removes their
 * metadata from storage.
 *
 * This function is safe to call frequently as it only performs cleanup when needed.
 *
 * @returns {Promise<Object>} Cleanup result
 * @returns {number} return.cleaned - Number of orphaned entries cleaned up
 * @returns {string[]} return.orphanedIds - Array of cleaned snooze IDs
 *
 * @example
 * // Manual cleanup
 * const result = await cleanupOrphanedWindowMetadata();
 * console.log(`Cleaned up ${result.cleaned} orphaned window metadata entries`);
 *
 * @example
 * // Automatic cleanup (called by SnoozeService every 5 minutes)
 * // In SnoozeService periodic check:
 * await cleanupOrphanedWindowMetadata();
 */
export async function cleanupOrphanedWindowMetadata() {
  // Window snooze IDs that still have tabs
  const activeWindowSnoozeIds = new Set(
    (await getSnoozedTabs()).map(tab => tab.windowSnoozeId).filter(Boolean)
  );
  const newestToClean = Date.now() - METADATA_GRACE_PERIOD_MS;
  let orphanedIds = [];

  await updateWindowMetadata(allMetadata => {
    orphanedIds = Object.keys(allMetadata).filter(snoozeId =>
      !activeWindowSnoozeIds.has(snoozeId) && (allMetadata[snoozeId].createdAt || 0) <= newestToClean
    );
    if (orphanedIds.length === 0) return false;

    console.log(`Cleaning up ${orphanedIds.length} orphaned window metadata entries:`, orphanedIds);
    orphanedIds.forEach(id => delete allMetadata[id]);
    return true;
  });

  return { cleaned: orphanedIds.length, orphanedIds };
}

/**
 * Snoozes an entire window with all its tabs until a specified duration.
 *
 * Orchestrates window-level snoozing by:
 * 1. Capturing window metadata (position, size, state) before closure
 * 2. Creating unique window snooze ID to link tabs together
 * 3. Storing window metadata separately from tab metadata
 * 4. Delegating tab snoozing to SnoozeService (with shared windowSnoozeId)
 *
 * The window closes by itself with its last tab. It is not closed explicitly: a tab opened
 * while the snooze was running is not in the snoozed list and must stay open.
 *
 * CRITICAL: Uses same timestamp for both snoozeId and snoozeUntil to prevent
 * race conditions during concurrent window snooze operations.
 *
 * @param {number} windowId - Chrome window ID to snooze
 * @param {number} duration - Duration in milliseconds until wake-up
 * @param {Object} [options={}] - Additional snooze options (passed to SnoozeService)
 * @param {string} [options.reason] - Reason for snoozing (e.g., 'manual', 'rule')
 * @param {string} [options.restorationMode] - Where to restore ('original', 'current', 'new')
 *
 * @returns {Promise<Object>} Snooze operation result
 * @returns {string} return.snoozeId - Unique window snooze identifier
 * @returns {number} return.snoozeUntil - Timestamp when window will wake
 * @returns {Object} return.windowMetadata - Captured window properties
 * @returns {number} return.tabCount - Number of tabs snoozed
 * @returns {Object[]} return.snoozedTabs - Array of snoozed tab objects
 * @returns {Object[]} return.leftOpen - Tabs that stay open, see SnoozeService.snoozeTabs
 *
 * @example
 * // Snooze window for 3 hours
 * const windowId = 123;
 * const duration = 3 * 60 * 60 * 1000;
 * const result = await snoozeWindow(windowId, duration, { reason: 'manual' });
 * console.log(`Snoozed ${result.tabCount} tabs until ${new Date(result.snoozeUntil)}`);
 *
 * @example
 * // Snooze with custom restoration mode
 * await snoozeWindow(windowId, duration, {
 *   reason: 'window_snooze',
 *   restorationMode: 'original' // restore to original window position
 * });
 */
export async function snoozeWindow(windowId, duration, options = {}) {
  // 1. Get window metadata BEFORE closing
  const windowMeta = await getWindowMetadata(windowId);

  // 2. Create unique snooze ID for this window
  // CRITICAL: Use same timestamp for both snoozeId and snoozeUntil calculation
  const now = Date.now();
  const snoozeId = `window_snooze_${now}_${windowId}`;
  const snoozeUntil = now + duration;

  // 3. Store window metadata with snooze info
  await storeWindowMetadata({
    snoozeId,
    windowId,
    snoozeUntil,
    createdAt: now,
    ...windowMeta
  });

  // 4. Get all tabs in window
  const tabs = await chrome.tabs.query({ windowId });
  const tabIds = tabs.map(t => t.id);

  // 5. Delegate tab snoozing to SnoozeService, which saves the tabs and then closes them.
  // Pass snoozeId so tabs know they belong to a snoozed window.
  let snoozedTabs, leftOpen;
  try {
    ({ snoozed: snoozedTabs, leftOpen } = await snoozeTabs(tabIds, snoozeUntil, {
      ...options,
      windowSnoozeId: snoozeId
    }));
  } catch (error) {
    // cleanupOrphanedWindowMetadata also covers this if some tabs were saved after all
    const saved = (await getSnoozedTabs()).some(tab => tab.windowSnoozeId === snoozeId);
    if (!saved) await deleteWindowMetadata(snoozeId);
    throw error;
  }
  if (snoozedTabs.length === 0) await deleteWindowMetadata(snoozeId);

  return {
    snoozeId,
    snoozeUntil,
    windowMetadata: windowMeta,
    tabCount: snoozedTabs.length,
    snoozedTabs,
    leftOpen
  };
}

/**
 * Restores a previously snoozed window with all its tabs and tab groups.
 *
 * Process:
 * 1. Retrieve snoozed tabs for window (required - fail if none found)
 * 2. Retrieve window metadata (optional - restored as a normal window if missing)
 * 3. Recreate the window, its tabs and its groups
 * 4. Remove the records of the tabs that opened, and the metadata once none are left
 *
 * Tabs that could not be opened stay snoozed and are returned in `failed`. If the window
 * cannot be created at all, nothing is removed and the error is thrown.
 *
 * A window that was minimized comes back as a normal window: it is being brought back to
 * be used, and Chrome does not allow a minimized window to have focus.
 *
 * @param {string} snoozeId - Window snooze identifier (e.g., 'window_snooze_1234567890_123')
 *
 * @returns {Promise<Object>} Restoration result
 * @returns {boolean} return.success - Whether every tab was restored
 * @returns {number|null} return.windowId - New window ID, or null if another call is already
 *   restoring this window
 * @returns {number} return.tabCount - Number of tabs restored
 * @returns {number} return.groupCount - Number of groups restored
 * @returns {Object} return.metadata - Original window metadata
 * @returns {Object[]} return.failed - Tabs that are still snoozed ({ id, url, error })
 * @returns {string[]} return.errors - Messages for anything that could not be restored
 *
 * @throws {Error} If no snoozed tabs found for window (orphaned metadata cleaned up)
 * @throws {Error} If the window or none of its tabs could be opened (everything stays snoozed)
 *
 * @example
 * // Restore snoozed window
 * const snoozeId = 'window_snooze_1234567890_123';
 * const result = await restoreWindow(snoozeId);
 * if (!result.success) {
 *   console.warn(`${result.failed.length} tabs are still snoozed:`, result.errors);
 * }
 */
export async function restoreWindow(snoozeId) {
  // 1. Get all snoozed tabs for this window FIRST
  const windowTabs = (await getSnoozedTabs()).filter(tab => tab.windowSnoozeId === snoozeId);

  if (windowTabs.length === 0) {
    // No tabs found - clean up any orphaned metadata and fail
    await deleteWindowMetadata(snoozeId);
    throw new Error(`No snoozed tabs found for window: ${snoozeId}. Metadata has been cleaned up.`);
  }

  // 2. Retrieve window metadata. Missing metadata isn't fatal - we have the tabs!
  const metadata = await retrieveWindowMetadata(snoozeId) || { snoozeId, state: 'normal', type: 'normal' };

  const claimed = await claimForWaking(windowTabs.map(tab => tab.id));
  if (claimed.length === 0) {
    // An alarm or a second click got here first; that call does the work
    return { success: true, windowId: null, tabCount: 0, groupCount: 0, metadata, failed: [], errors: [] };
  }

  // 3. Recreate the window
  let created;
  try {
    created = await createWindowWithTabsAndGroups({
      tabs: claimed.map(tab => ({
        url: tab.url,
        pinned: tab.pinned || false,
        groupKey: tab.groupId || null,
        groupInfo: tab.groupId ? (tab.groupInfo || {}) : null,
        metadata: { id: tab.id }
      })),
      createNewWindow: true,
      focused: true,
      windowState: metadata.state === 'minimized' ? 'normal' : metadata.state,
      includeSystemTabs: true // These tabs were open in this browser, so try them all
    });
  } catch (error) {
    // Nothing was opened: keep every tab snoozed
    await releaseFromWaking(claimed);
    throw error;
  }

  // 4. Remove only what was actually restored
  const failed = created.failedTabs.map(tab => ({ id: tab.metadata.id, url: tab.url, error: tab.error }));
  await finishWaking(claimed, new Map(failed.map(tab => [tab.id, tab.error])));
  if (failed.length === 0) {
    await deleteWindowMetadata(snoozeId);
  }

  return {
    success: failed.length === 0,
    windowId: created.windowId,
    tabCount: created.stats.tabsCreated,
    groupCount: created.stats.groupsCreated,
    metadata,
    failed,
    errors: created.stats.warnings
  };
}

/**
 * Deletes a snoozed window and all its tabs without restoring them.
 *
 * @param {string} snoozeId - Window snooze identifier
 *
 * @returns {Promise<number>} Number of snoozed tabs deleted
 *
 * @example
 * const deletedCount = await deleteSnoozedWindow('window_snooze_1234567890_123');
 */
export async function deleteSnoozedWindow(snoozeId) {
  const windowTabs = (await getSnoozedTabs()).filter(tab => tab.windowSnoozeId === snoozeId);
  for (const tab of windowTabs) {
    await deleteSnoozedTab(tab.id);
  }
  await deleteWindowMetadata(snoozeId);
  return windowTabs.length;
}

/**
 * Deduplicates tabs within a specific window.
 *
 * THIN wrapper that delegates to DeduplicationOrchestrator for all business logic.
 * Finds and closes duplicate tabs within window scope. The strategy says which copy stays.
 *
 * @param {number} windowId - Chrome window ID to deduplicate
 * @param {string} [strategy='oldest'] - Which duplicate to keep (see DeduplicationOrchestrator)
 * @param {boolean} [dryRun=false] - Preview mode (don't actually close tabs)
 * @param {boolean} [protectPinned=false] - Never close pinned tabs. They still count as copies
 * @param {object} [closedBy] - Why, for the list of closed tabs (see ClosedTabsService.expectClosing)
 *
 * @returns {Promise<Array>} One result for each tab to close (from DeduplicationOrchestrator)
 *
 * @example
 * // Remove duplicates, keeping oldest tabs
 * const result = await deduplicateWindow(123, 'oldest');
 * console.log(`Closed ${result.filter(r => r.success).length} duplicate tabs`);
 *
 * @example
 * // Preview what would be closed
 * const preview = await deduplicateWindow(123, 'newest', true);
 * console.log(`Would close ${preview.length} tabs`);
 */
export async function deduplicateWindow(windowId, strategy = 'oldest', dryRun = false, protectPinned = false, closedBy = undefined) {
  // THIN - delegate to orchestrator
  return await deduplicateWindowOrchestrator(windowId, strategy, dryRun, protectPinned, closedBy);
}

/**
 * Counts duplicate tabs in a specific window.
 *
 * Uses SelectionService to identify tabs with duplicate URLs (normalized for comparison).
 * Useful for showing duplicate counts in UI without performing deduplication.
 *
 * @param {number} windowId - Chrome window ID
 *
 * @returns {Promise<number>} Count of duplicate tabs in window
 *
 * @example
 * // Show duplicate count in window stats
 * const dupeCount = await getWindowDuplicateCount(123);
 * if (dupeCount > 0) {
 *   console.log(`Window has ${dupeCount} duplicate tabs`);
 * }
 */
export async function getWindowDuplicateCount(windowId) {
  const tabs = await chrome.tabs.query({ windowId });
  const dupes = await selectTabs({
    tabs,
    duplicates: true
  });
  return dupes.length;
}

/**
 * Retrieves comprehensive statistics for a window.
 *
 * Aggregates multiple metrics including tab counts, group counts, pinned tabs,
 * duplicate counts, and window metadata. Useful for dashboard analytics and
 * window management UI.
 *
 * @param {number} windowId - Chrome window ID
 *
 * @returns {Promise<Object>} Window statistics
 * @returns {number} return.windowId - Window ID
 * @returns {number} return.tabCount - Total number of tabs
 * @returns {number} return.groupedTabs - Number of tabs in groups
 * @returns {number} return.pinnedTabs - Number of pinned tabs
 * @returns {number} return.duplicateCount - Number of duplicate tabs
 * @returns {Object} return.metadata - Window metadata (position, size, state)
 *
 * @example
 * // Get window stats for dashboard
 * const stats = await getWindowStats(123);
 * console.log(`Window: ${stats.tabCount} tabs, ${stats.duplicateCount} duplicates, ${stats.groupedTabs} grouped`);
 *
 * @example
 * // Find windows with many duplicates
 * const windows = await getAllWindows();
 * for (const window of windows) {
 *   const stats = await getWindowStats(window.id);
 *   if (stats.duplicateCount > 10) {
 *     console.log(`Window ${window.id} has ${stats.duplicateCount} duplicates`);
 *   }
 * }
 */
export async function getWindowStats(windowId) {
  const tabs = await chrome.tabs.query({ windowId });
  const metadata = await getWindowMetadata(windowId);

  return {
    windowId,
    tabCount: tabs.length,
    groupedTabs: tabs.filter(t => t.groupId !== -1).length,
    pinnedTabs: tabs.filter(t => t.pinned).length,
    duplicateCount: await getWindowDuplicateCount(windowId),
    metadata
  };
}

/**
 * Binds a collection to a Chrome window (activates collection).
 *
 * Delegates to CollectionService.bindToWindow() for persistence and updates the
 * in-memory cache for fast lookups. Handles rebinding by clearing old cache entries.
 *
 * A window has one collection at most: another one that is bound to it is unbound first. It
 * stays saved with the tabs it has.
 *
 * @param {string} collectionId - Collection ID to bind
 * @param {number} windowId - Chrome window ID to bind to
 * @param {Object} [open] - What is open in the window (see CollectionService.bindToWindow)
 * @param {Map<string, number>} [open.tabIds] - Saved tab ID → Chrome tab ID
 * @param {Map<string, number>} [open.groupIds] - Folder ID → Chrome tab group ID
 *
 * @returns {Promise<Object>} Updated collection object
 * @returns {number} return.windowId - Now set to provided windowId
 * @returns {boolean} return.isActive - Now true
 *
 * @throws {Error} If collection not found (from CollectionService)
 *
 * @example
 * // Bind saved collection to window
 * const collection = await bindCollectionToWindow('col_123', 456);
 * console.log(collection.isActive); // true
 * console.log(collection.windowId); // 456
 */
export async function bindCollectionToWindow(collectionId, windowId, open) {
  const allCollections = await selectCollections({});

  // If collection was bound to a different window, clear that cache entry
  const currentCollection = allCollections.find(c => c.id === collectionId);
  if (!currentCollection) {
    throw new Error(`Collection not found: ${collectionId}`);
  }
  if (currentCollection.windowId !== null && currentCollection.windowId !== windowId) {
    collectionCache.delete(currentCollection.windowId);
  }

  const replaced = allCollections.filter(c => c.isActive && c.windowId === windowId && c.id !== collectionId);
  for (const collection of replaced) {
    await unbindCollectionFromWindow(collection.id);
  }

  // Delegate to CollectionService for persistence
  const updated = await CollectionService.bindToWindow(collectionId, windowId, open);

  // Update cache
  collectionCache.set(windowId, collectionId);

  // Broadcast collection state change to all UI surfaces
  await broadcastCollectionUpdate(collectionId);

  return updated;
}

/**
 * Unbinds a collection from its Chrome window (saves collection).
 *
 * Delegates to CollectionService.unbindFromWindow() for persistence and clears the
 * in-memory cache entry. Idempotent - safe to call on already unbound collections.
 *
 * @param {string} collectionId - Collection ID to unbind
 * @param {Object} [options] - As for CollectionService.unbindFromWindow
 *
 * @returns {Promise<Object>} Updated collection object
 * @returns {null} return.windowId - Now null
 * @returns {boolean} return.isActive - Now false
 *
 * @throws {Error} If collection not found (from CollectionService)
 *
 * @example
 * // Unbind active collection (window closing)
 * const collection = await unbindCollectionFromWindow('col_123');
 * console.log(collection.isActive); // false
 * console.log(collection.windowId); // null
 */
export async function unbindCollectionFromWindow(collectionId, options) {
  // Get current collection state to find windowId for cache clearing
  const currentCollection = await getCollection(collectionId);
  if (!currentCollection) {
    throw new Error(`Collection not found: ${collectionId}`);
  }

  // Clear cache if collection was bound
  if (currentCollection.windowId !== null) {
    collectionCache.delete(currentCollection.windowId);
  }

  // Delegate to CollectionService for persistence
  const updated = await CollectionService.unbindFromWindow(collectionId, options);

  // Broadcast collection state change to all UI surfaces
  await broadcastCollectionUpdate(collectionId);

  return updated;
}

/**
 * Gets the collection bound to a specific window.
 *
 * Uses cache-first lookup for performance. If not in cache, queries all active
 * collections and updates cache. Returns null if no collection is bound.
 *
 * Cache behavior:
 * - Cache hit: Return immediately (O(1))
 * - Cache miss: Query database, update cache, return result (O(n) where n = active collections)
 *
 * @param {number} windowId - Chrome window ID
 *
 * @returns {Promise<Object|null>} Collection object or null if not bound
 *
 * @example
 * // Check if window has bound collection
 * const collection = await getCollectionForWindow(123);
 * if (collection) {
 *   console.log(`Window 123 has collection: ${collection.name}`);
 * } else {
 *   console.log('Window 123 has no bound collection');
 * }
 */
export async function getCollectionForWindow(windowId) {
  // Check cache first (fast path)
  if (collectionCache.has(windowId)) {
    const collectionId = collectionCache.get(windowId);
    const collection = await getCollection(collectionId);

    // If collection exists, return it
    if (collection) {
      return collection;
    } else {
      // Collection was deleted, clear cache entry
      collectionCache.delete(windowId);
      return null;
    }
  }

  // Cache miss - query all collections and filter for active ones
  // Note: We avoid using selectCollections({ isActive: true }) because it can fail
  // with IDBIndex errors if isActive values are inconsistent (null vs boolean)
  const allCollections = await selectCollections({});
  const activeCollections = allCollections.filter(c => c.isActive === true);

  // Find collection with matching windowId
  const collection = activeCollections.find(col => col.windowId === windowId);

  if (collection) {
    // Update cache for future lookups
    collectionCache.set(windowId, collection.id);
    return collection;
  }

  return null;
}

/**
 * Rebuilds the collection cache from all active collections.
 *
 * Queries all active collections and rebuilds the in-memory cache. Called on
 * extension startup to warm the cache or after cache invalidation.
 *
 * Additionally, performs orphaned collection cleanup:
 * - Detects collections bound to non-existent windows
 * - Automatically unbinds orphaned collections (isActive=false, windowId=null)
 * - Ensures cache consistency with actual Chrome windows
 *
 * Performance: O(n) where n = number of active collections
 *
 * @returns {Promise<void>}
 *
 * @example
 * // Rebuild cache on extension startup
 * await rebuildCollectionCache();
 * console.log('Collection cache rebuilt');
 */
export async function rebuildCollectionCache() {
  // Clear existing cache
  collectionCache.clear();

  // Get all collections and filter for active ones
  // Note: We avoid using selectCollections({ isActive: true }) because it can fail
  // with IDBIndex errors if isActive values are inconsistent (null vs boolean)
  const allCollections = await selectCollections({});
  const activeCollections = allCollections.filter(c => c.isActive === true);

  // Get all existing window IDs
  const allWindows = await chrome.windows.getAll();
  const existingWindowIds = new Set((allWindows || []).map(w => w.id));

  // Rebuild cache and detect orphaned collections
  const orphanedCollections = [];

  for (const collection of activeCollections) {
    if (collection.windowId !== null) {
      // Check if window still exists
      if (existingWindowIds.has(collection.windowId)) {
        // Window exists - add to cache
        collectionCache.set(collection.windowId, collection.id);
      } else {
        // Window doesn't exist - mark as orphaned
        console.warn(`Detected orphaned collection ${collection.id} bound to non-existent window ${collection.windowId}`);
        orphanedCollections.push(collection.id);
      }
    }
  }

  // Unbind orphaned collections
  if (orphanedCollections.length > 0) {
    console.log(`Unbinding ${orphanedCollections.length} orphaned collections:`, orphanedCollections);
    for (const collectionId of orphanedCollections) {
      await unbindCollectionFromWindow(collectionId);
    }
    console.log('Orphaned collections cleaned up');
  }
}

/**
 * Clears the collection cache.
 *
 * Removes all entries from the in-memory cache. Used for testing or when
 * cache invalidation is needed.
 *
 * @returns {void}
 *
 * @example
 * // Clear cache (testing)
 * clearCollectionCache();
 */
export function clearCollectionCache() {
  collectionCache.clear();
}

/**
 * Broadcasts a collection update message to all UI surfaces.
 *
 * Private helper that notifies side panels, dashboards, and other UI components
 * that a collection's state has changed. This ensures all views refresh to show
 * the updated active/saved state. Errors are silently ignored if no listeners
 * are present (e.g., side panel not open).
 *
 * @param {string} collectionId - Collection that was updated
 * @returns {void}
 *
 * @private
 */
async function broadcastCollectionUpdate(collectionId) {
  try {
    await chrome.runtime.sendMessage({
      action: 'collection.updated',
      data: { collectionId }
    });
  } catch (error) {
    // Ignore errors if no listeners (e.g., side panel not open)
    // This is expected behavior when UI surfaces aren't active
  }
}

/**
 * Checks whether a Chrome window is open.
 *
 * @param {number} windowId - Chrome window ID
 * @returns {Promise<boolean>} True if the window exists
 *
 * @example
 * if (!await windowExists(collection.windowId)) {
 *   await unbindCollectionFromWindow(collection.id);
 * }
 */
export async function windowExists(windowId) {
  try {
    await chrome.windows.get(windowId);
    return true;
  } catch {
    return false;
  }
}

/**
 * Focuses a Chrome window (brings it to the front).
 *
 * Activates the specified window and brings it to the foreground. Commonly used by
 * keyboard shortcuts and collection management features to quickly jump to a specific window.
 *
 * @param {number} windowId - Chrome window ID to focus
 * @returns {Promise<object>} Result with success status
 * @returns {boolean} return.success - True if window was focused
 * @returns {string} return.error - Error message (if failed)
 *
 * @example
 * const result = await focusWindow(123);
 * if (result.success) {
 *   console.log('Window focused successfully');
 * }
 */
export async function focusWindow(windowId) {
  try {
    await chrome.windows.update(windowId, { focused: true });
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

/**
 * Closes a Chrome window.
 *
 * Closes the specified window and all its tabs. If a collection may be open in the window, use
 * ProgressiveSyncService.closeWindow(), which saves it first.
 *
 * @param {number} windowId - Chrome window ID to close
 * @param {object} [options]
 * @param {object} [options.closedBy] - Why, for the list of closed tabs (see ClosedTabsService.expectClosing)
 * @returns {Promise<object>} Result with success status
 * @returns {boolean} return.success - True if window was closed
 * @returns {string} return.error - Error message (if failed)
 *
 * @example
 * const result = await closeWindow(123);
 * if (result.success) {
 *   console.log('Window closed successfully');
 * }
 */
export async function closeWindow(windowId, { closedBy } = {}) {
  try {
    if (closedBy) await expectClosing((await chrome.tabs.query({ windowId })).map(tab => tab.id), closedBy);
    await chrome.windows.remove(windowId);
    return { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

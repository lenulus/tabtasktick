/**
 * @file CollectionService - Collection lifecycle management
 *
 * @description
 * CollectionService handles creation, updating, deletion, and window binding for
 * collections in TabTaskTick. Collections are persistent windows that can be active
 * (bound to a browser window) or saved (stored in IndexedDB without a window).
 *
 * This service enforces business logic around collection state transitions:
 * - Creating collections with proper metadata initialization
 * - Updating collections while preserving immutable fields
 * - Window binding/unbinding (active ↔ saved state transitions)
 * - Cascade deletion via storage utilities
 *
 * State management follows a strict model:
 * - isActive + windowId are managed ONLY via bindToWindow/unbindFromWindow
 * - Direct updates to these fields are ignored (use dedicated methods)
 * - lastAccessed timestamp updated on all modifications
 * - createdAt timestamp immutable after creation
 *
 * @module services/execution/CollectionService
 *
 * @architecture
 * - Layer: Execution Service
 * - Dependencies: storage-queries.js (CRUD utilities, no business logic), FolderService and TabService
 *   (records of new folders and tabs), windowCreation (which pages can be opened again)
 * - Used By: CaptureWindowService, RestoreCollectionService, UI surfaces
 * - Storage: IndexedDB (via storage-queries.js)
 *
 * @example
 * // Create new saved collection
 * import * as CollectionService from './services/execution/CollectionService.js';
 *
 * const collection = await CollectionService.createCollection({
 *   name: 'Project Research',
 *   description: 'OAuth 2.0 implementation docs',
 *   icon: '🔐',
 *   color: '#FF5722',
 *   tags: ['work', 'backend']
 * });
 *
 * @example
 * // Create active collection bound to window
 * const activeCollection = await CollectionService.createCollection({
 *   name: 'Active Project',
 *   windowId: 123
 * });
 *
 * @example
 * // Update collection metadata
 * const updated = await CollectionService.updateCollection('col_123', {
 *   name: 'Updated Name',
 *   tags: ['work', 'urgent']
 * });
 *
 * @example
 * // Bind saved collection to window (activate)
 * const activated = await CollectionService.bindToWindow('col_123', 456);
 *
 * @example
 * // Unbind collection from window (save)
 * const saved = await CollectionService.unbindFromWindow('col_123');
 */

import {
  saveCollection,
  changeCollection,
  changeCompleteCollection,
  saveCompleteCollection,
  deleteCollection as deleteCollectionStorage
} from '../utils/storage-queries.js';
import { isSystemTab } from '../utils/windowCreation.js';
import { buildFolder } from './FolderService.js';
import { buildTab } from './TabService.js';
import { t } from '../utils/i18n.js';

/**
 * Folder for tabs that are added one at a time, if the collection has no folder yet
 * @constant
 */
const DEFAULT_FOLDER = { name: 'Unsorted', color: 'grey' };

/**
 * Real-time tracking settings that apply unless a collection has its own
 * @constant
 */
export const DEFAULT_TRACKING_SETTINGS = {
  trackingEnabled: true,   // Enable real-time tracking by default
  syncDebounceMs: 2000     // Save changes at most 2 seconds later
};

/**
 * Creates a new collection with metadata initialization.
 *
 * Generates unique ID, sets creation/access timestamps, and validates required fields.
 * Collections can be created as active (with windowId) or saved (without windowId).
 *
 * Required fields:
 * - name: User-visible collection name
 *
 * Optional fields:
 * - description: Long-form description (markdown supported)
 * - icon: Emoji icon (e.g., '📁')
 * - color: Hex color code (e.g., '#4285F4')
 * - tags: Array of tag strings (default: [])
 * - windowId: Chrome window ID if binding on creation (makes isActive=true)
 * - settings: Progressive sync settings (default: tracking enabled, 2s debounce)
 *
 * State initialization:
 * - id: Generated via crypto.randomUUID()
 * - isActive: true if windowId provided, false otherwise
 * - metadata.createdAt: Current timestamp
 * - metadata.lastAccessed: Current timestamp
 * - settings: Default progressive sync settings
 *
 * @param {Object} params - Collection parameters
 * @param {string} params.name - Collection name (required, non-empty)
 * @param {string} [params.description] - Description text
 * @param {string} [params.icon] - Emoji icon
 * @param {string} [params.color] - Hex color code
 * @param {string[]} [params.tags] - Tag array (default: [])
 * @param {number} [params.windowId] - Chrome window ID (optional, makes active)
 * @param {Object} [params.settings] - Progressive sync settings (optional)
 *
 * @returns {Promise<Object>} Created collection object
 * @returns {string} return.id - Generated UUID
 * @returns {string} return.name - Collection name
 * @returns {boolean} return.isActive - Window binding state
 * @returns {number|null} return.windowId - Chrome window ID or null
 * @returns {Object} return.metadata - Timestamp metadata
 * @returns {Object} return.settings - Progressive sync settings
 *
 * @throws {Error} If name is missing or empty
 * @throws {Error} If storage operation fails
 *
 * @example
 * // Create saved collection
 * const collection = await createCollection({
 *   name: 'Research Project',
 *   tags: ['work', 'backend']
 * });
 * console.log(collection.isActive); // false
 *
 * @example
 * // Create active collection with custom settings
 * const active = await createCollection({
 *   name: 'Active Work',
 *   windowId: 123,
 *   settings: {
 *     trackingEnabled: true,
 *     autoSync: true,
 *     syncDebounceMs: 5000
 *   }
 * });
 * console.log(active.isActive); // true
 * console.log(active.windowId); // 123
 */
export async function createCollection(params) {
  const collection = buildCollection(params);

  // Save to IndexedDB
  await saveCollection(collection);

  return collection;
}

/**
 * Builds the record of a new collection without saving it.
 *
 * For callers that save the collection together with its folders and tabs in one step.
 *
 * @param {Object} params - Same as for createCollection
 * @returns {Object} Collection record
 * @throws {Error} If name is missing or empty
 */
export function buildCollection(params) {
  // Validation
  if (!params.name || params.name.trim() === '') {
    throw new Error('Collection name is required');
  }

  const now = Date.now();

  return {
    id: crypto.randomUUID(),
    name: params.name,
    description: params.description || undefined,
    icon: params.icon || undefined,
    color: params.color || undefined,
    tags: params.tags || [],
    windowId: params.windowId || null,
    isActive: !!params.windowId, // Active if windowId provided
    settings: { ...DEFAULT_TRACKING_SETTINGS, ...params.settings },
    metadata: {
      createdAt: params.metadata?.createdAt ?? now,
      lastAccessed: params.metadata?.lastAccessed ?? now
    }
  };
}

/**
 * Updates an existing collection with new values.
 *
 * Merges provided updates with existing collection data while preserving:
 * - id (immutable)
 * - isActive (use bindToWindow/unbindFromWindow)
 * - windowId (use bindToWindow/unbindFromWindow)
 * - metadata.createdAt (immutable)
 *
 * Always updates:
 * - metadata.lastAccessed (current timestamp)
 *
 * Validation:
 * - Collection must exist
 * - name cannot be empty string
 * - tags must be array if provided
 *
 * @param {string} id - Collection ID
 * @param {Object} updates - Fields to update
 * @param {string} [updates.name] - New collection name
 * @param {string} [updates.description] - New description
 * @param {string} [updates.icon] - New icon
 * @param {string} [updates.color] - New color
 * @param {string[]} [updates.tags] - New tags array
 *
 * @returns {Promise<Object>} Updated collection object
 *
 * @throws {Error} If collection not found
 * @throws {Error} If name is empty string
 * @throws {Error} If tags is not an array
 * @throws {Error} If storage operation fails
 *
 * @example
 * // Update name and tags
 * const updated = await updateCollection('col_123', {
 *   name: 'New Name',
 *   tags: ['urgent', 'work']
 * });
 *
 * @example
 * // Attempting to update isActive is ignored
 * const result = await updateCollection('col_123', {
 *   name: 'Valid Update',
 *   isActive: true  // Ignored - use bindToWindow instead
 * });
 * console.log(result.isActive); // Unchanged
 */
export async function updateCollection(id, updates) {
  return changeCollection(id, existing => {
    // Validate updates
    if (updates.name !== undefined && updates.name.trim() === '') {
      throw new Error('Collection name cannot be empty');
    }

    if (updates.tags !== undefined && !Array.isArray(updates.tags)) {
      throw new Error('Tags must be an array');
    }

    // Merge updates with existing, preserving immutable fields
    return {
      ...existing,
      ...updates,
      settings: updates.settings ? { ...existing.settings, ...updates.settings } : existing.settings,
      // Preserve immutable fields
      id: existing.id,
      isActive: existing.isActive, // Use bindToWindow/unbindFromWindow
      windowId: existing.windowId, // Use bindToWindow/unbindFromWindow
      metadata: {
        ...existing.metadata,
        ...(updates.metadata || {}), // Merge metadata updates (tabCount, folderCount, etc.)
        createdAt: existing.metadata.createdAt, // Immutable
        lastAccessed: Date.now() // Always update
      }
    };
  });
}

/**
 * Adds a page to a collection, or to a new one, in a single step: either all of it is stored or
 * nothing is.
 *
 * The page goes to the end of the folder "Unsorted" if there is one, or else of the first folder.
 *
 * @param {Object} params
 * @param {string} [params.collectionId] - Collection to add the page to
 * @param {string} [params.newCollectionName] - Name of the collection to create instead
 * @param {string} params.url - Address of the page
 * @param {string} [params.title] - Title of the page
 * @param {string} [params.note] - Note of the user
 * @returns {Promise<{collection: Object, tab: Object}>} The collection as it is now, and the saved tab
 * @throws {Error} If the collection does not exist, or the page cannot be opened again (chrome:// etc.)
 *
 * @example
 * await addPage({ collectionId, url: 'https://example.com', title: 'Example', note: 'Read this' });
 */
export async function addPage({ collectionId, newCollectionName, url, title, note }) {
  if (isSystemTab(url)) throw new Error(t('collection_pageNotSavable'));

  const plan = ({ collection, folders, tabs }) => {
    const [firstFolder] = [...folders].sort((a, b) => a.position - b.position);
    const existingFolder = folders.find(folder => folder.name === DEFAULT_FOLDER.name) ?? firstFolder;
    const folder = existingFolder ?? buildFolder({ ...DEFAULT_FOLDER, collectionId: collection.id, position: 0 });
    const positions = tabs.filter(tab => tab.folderId === folder.id).map(tab => tab.position);
    const tab = buildTab({
      collectionId: collection.id,
      folderId: folder.id,
      url,
      title: title || url,
      note,
      position: Math.max(-1, ...positions) + 1
    });

    return {
      collection: {
        ...collection,
        metadata: {
          ...collection.metadata,
          tabCount: tabs.length + 1,
          folderCount: folders.length + (existingFolder ? 0 : 1),
          lastAccessed: Date.now()
        }
      },
      savedFolders: existingFolder ? [] : [folder],
      savedTabs: [tab]
    };
  };

  let changes;
  if (collectionId) {
    changes = await changeCompleteCollection(collectionId, plan);
    if (!changes) throw new Error(`Collection not found: ${collectionId}`);
  } else {
    changes = plan({ collection: buildCollection({ name: newCollectionName }), folders: [], tabs: [] });
    await saveCompleteCollection({ collection: changes.collection, folders: changes.savedFolders, tabs: changes.savedTabs });
  }

  return { collection: changes.collection, tab: changes.savedTabs[0] };
}

/**
 * Deletes a collection with cascade delete.
 *
 * Deletes collection and all related entities:
 * - All folders in collection (cascade)
 * - All tabs in collection, grouped or not (cascade)
 * - All tasks in collection
 *
 * Cascade delete is handled by storage utility (storage-queries.js).
 * This is a thin wrapper for consistency with service pattern.
 *
 * @param {string} id - Collection ID to delete
 *
 * @returns {Promise<void>}
 *
 * @throws {Error} If storage operation fails
 *
 * @example
 * // Delete collection (removes all folders, tabs, tasks)
 * await deleteCollection('col_123');
 */
export async function deleteCollection(id) {
  await deleteCollectionStorage(id);
}

/**
 * Binds a collection to a Chrome window (activates collection).
 *
 * State transition: SAVED → ACTIVE
 * - Sets windowId to provided Chrome window ID
 * - Sets isActive to true
 * - Records which open tab and tab group each saved tab and folder stands for. These ids only
 *   mean something while the collection is open, so ids from an earlier window are dropped
 * - Updates tab and folder counts and lastAccessed timestamp
 *
 * To bind from outside this module use WindowService.bindCollectionToWindow, which also makes
 * sure that a window has only one collection.
 *
 * Used when:
 * - Opening a saved collection (creates new window, then binds)
 * - Capturing an existing window as collection (binds to that window)
 * - Rebinding collection to different window
 *
 * @param {string} collectionId - Collection ID to bind
 * @param {number} windowId - Chrome window ID to bind to
 * @param {Object} [open] - What is open in the window
 * @param {Map<string, number>} [open.tabIds] - Saved tab ID → Chrome tab ID
 * @param {Map<string, number>} [open.groupIds] - Folder ID → Chrome tab group ID
 *
 * @returns {Promise<Object>} Updated collection object
 * @returns {number} return.windowId - Now set to provided windowId
 * @returns {boolean} return.isActive - Now true
 *
 * @throws {Error} If collection not found
 * @throws {Error} If storage operation fails
 *
 * @example
 * // Activate saved collection by binding to new window
 * const newWindowId = 456;
 * const activated = await bindToWindow('col_123', newWindowId);
 * console.log(activated.isActive); // true
 * console.log(activated.windowId); // 456
 *
 * @example
 * // Rebind to different window
 * const rebound = await bindToWindow('col_123', 789);
 * console.log(rebound.windowId); // 789 (changed)
 */
export async function bindToWindow(collectionId, windowId, { tabIds = new Map(), groupIds = new Map() } = {}) {
  const changes = await changeCompleteCollection(collectionId, ({ collection, folders, tabs }) => {
    const isSameWindow = collection.windowId === windowId;
    const idFor = (ids, record, currentId) => ids.get(record.id) ?? (isSameWindow ? currentId : undefined);

    return {
      collection: {
        ...collection,
        windowId,
        isActive: true,
        windowClosedAt: undefined,
        metadata: {
          ...collection.metadata,
          tabCount: tabs.length,
          folderCount: folders.length,
          lastAccessed: Date.now()
        }
      },
      savedTabs: tabs.map(tab => ({ ...tab, tabId: idFor(tabIds, tab, tab.tabId) })),
      savedFolders: folders.map(folder => ({ ...folder, groupId: idFor(groupIds, folder, folder.groupId) }))
    };
  });

  if (!changes) {
    throw new Error(`Collection not found: ${collectionId}`);
  }

  return changes.collection;
}

/**
 * Unbinds a collection from its Chrome window (saves collection).
 *
 * State transition: ACTIVE → SAVED
 * - Sets windowId to null
 * - Sets isActive to false
 * - Forgets which open tabs and tab groups its tabs and folders stood for, so that nothing done
 *   to those tabs afterwards can reach this collection
 * - Updates lastAccessed timestamp
 *
 * Used when:
 * - User closes window containing collection
 * - Manually saving active collection
 *
 * Idempotent: Safe to call on already-saved collections.
 *
 * @param {string} collectionId - Collection ID to unbind
 * @param {Object} [options]
 * @param {boolean} [options.windowClosed=false] - The window was closed, and not by the extension.
 *   Maybe Chrome is being quit, so `windowClosedAt` says when: see connectRestoredWindows in
 *   ProgressiveSyncService. It has to be stored in the same step, because Chrome can end any moment
 *
 * @returns {Promise<Object>} Updated collection object
 * @returns {null} return.windowId - Now null
 * @returns {boolean} return.isActive - Now false
 *
 * @throws {Error} If collection not found
 * @throws {Error} If storage operation fails
 *
 * @example
 * // Save active collection (window closed)
 * const saved = await unbindFromWindow('col_123');
 * console.log(saved.isActive); // false
 * console.log(saved.windowId); // null
 *
 * @example
 * // Idempotent - safe to call on saved collection
 * await unbindFromWindow('col_already_saved');
 * // No error, collection remains saved
 */
export async function unbindFromWindow(collectionId, { windowClosed = false } = {}) {
  const changes = await changeCompleteCollection(collectionId, ({ collection, folders, tabs }) => ({
    collection: {
      ...collection,
      windowId: null,
      isActive: false,
      windowClosedAt: windowClosed ? Date.now() : undefined,
      metadata: {
        ...collection.metadata,
        lastAccessed: Date.now()
      }
    },
    savedTabs: tabs.filter(tab => tab.tabId).map(tab => ({ ...tab, tabId: undefined })),
    savedFolders: folders.filter(folder => folder.groupId).map(folder => ({ ...folder, groupId: undefined }))
  }));

  if (!changes) {
    throw new Error(`Collection not found: ${collectionId}`);
  }

  return changes.collection;
}

/**
 * Updates collection progressive sync settings.
 *
 * Allows fine-grained control over real-time tracking behavior:
 * - trackingEnabled: Enable/disable Chrome event listeners for this collection
 * - autoSync: Enable/disable automatic syncing (requires trackingEnabled)
 * - syncDebounceMs: Longest time before a change is saved (0-10000ms)
 *
 * Validation:
 * - syncDebounceMs must be 0-10000 (0s to 10s)
 * - autoSync requires trackingEnabled (disabled if tracking off)
 *
 * @param {string} collectionId - Collection ID
 * @param {Object} settings - Settings to update
 * @param {boolean} [settings.trackingEnabled] - Enable real-time tracking
 * @param {boolean} [settings.autoSync] - Enable auto-sync (requires trackingEnabled)
 * @param {number} [settings.syncDebounceMs] - Sync delay in milliseconds (0-10000)
 *
 * @returns {Promise<Object>} Updated collection object
 *
 * @throws {Error} If collection not found
 * @throws {Error} If syncDebounceMs out of range (0-10000)
 * @throws {Error} If storage operation fails
 *
 * @example
 * // Disable tracking for collection
 * const updated = await updateCollectionSettings('col_123', {
 *   trackingEnabled: false
 * });
 *
 * @example
 * // Increase debounce for high-churn collection
 * const updated = await updateCollectionSettings('col_123', {
 *   syncDebounceMs: 5000  // 5 seconds
 * });
 *
 * @example
 * // Manual sync mode (tracking on, auto-sync off)
 * const updated = await updateCollectionSettings('col_123', {
 *   trackingEnabled: true,
 *   autoSync: false
 * });
 */
export async function updateCollectionSettings(collectionId, settings) {
  return changeCollection(collectionId, existing => {
    // Validate settings
    if (settings.syncDebounceMs !== undefined) {
      if (typeof settings.syncDebounceMs !== 'number' || settings.syncDebounceMs < 0 || settings.syncDebounceMs > 10000) {
        throw new Error('syncDebounceMs must be between 0 and 10000 (milliseconds)');
      }
    }

    // Merge settings with existing
    const updatedSettings = {
      ...existing.settings,
      ...settings
    };

    // If tracking disabled, also disable autoSync
    if (updatedSettings.trackingEnabled === false) {
      updatedSettings.autoSync = false;
    }

    return {
      ...existing,
      settings: updatedSettings,
      metadata: {
        ...existing.metadata,
        lastAccessed: Date.now()
      }
    };
  });
}

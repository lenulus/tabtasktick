/**
 * Storage Query Utilities
 *
 * Simple CRUD operations for TabTaskTick's IndexedDB stores.
 * Called ONLY by execution services - no business logic here.
 *
 * Stores: collections, folders, tabs, tasks, closedTabs
 * Pattern: Each operation uses withTransaction() for atomicity
 * Returns: Standardized {success, data, error} objects
 */

import {
  withTransaction,
  getAllFromIndex,
  getFromStore,
  putInStore,
  deleteFromStore,
  getAllFromStore,
  getAllKeysFromStore,
  QuotaExceededError
} from './db.js';

// ============================================================================
// COLLECTIONS
// ============================================================================

/**
 * Get collection by ID
 *
 * @param {string} id - Collection ID
 * @returns {Promise<Object|null>} Collection or null if not found
 */
export async function getCollection(id) {
  try {
    const result = await withTransaction(['collections'], 'readonly', async (tx) => {
      const store = tx.objectStore('collections');
      return await getFromStore(store, id);
    });
    return result || null;
  } catch (error) {
    console.error('getCollection failed:', error);
    throw error;
  }
}

/**
 * Get all collections
 *
 * @returns {Promise<Array>} All collections
 */
export async function getAllCollections() {
  try {
    return await withTransaction(['collections'], 'readonly', async (tx) => {
      const store = tx.objectStore('collections');
      return await getAllFromStore(store);
    });
  } catch (error) {
    console.error('getAllCollections failed:', error);
    throw error;
  }
}

/**
 * Get collections by index
 * Generic query helper for any index
 *
 * IMPORTANT: IndexedDB does NOT support boolean values as keys.
 * If querying a boolean index (like isActive), we fall back to
 * fetching all collections and filtering in memory.
 *
 * @param {string} indexName - Index name (isActive, tags, lastAccessed)
 * @param {*} value - Value to match
 * @returns {Promise<Array>} Matching collections
 */
export async function getCollectionsByIndex(indexName, value) {
  try {
    // IndexedDB valid key types: Number, String, Date, Array, Binary
    // Booleans are NOT valid keys, so we fall back to full scan + filter
    if (typeof value === 'boolean') {
      console.log(`getCollectionsByIndex: Boolean value detected for ${indexName}, using fallback`);
      const allCollections = await getAllCollections();
      return allCollections.filter(c => c[indexName] === value);
    }

    // Use index query for non-boolean values
    return await withTransaction(['collections'], 'readonly', async (tx) => {
      const store = tx.objectStore('collections');
      const index = store.index(indexName);
      return await getAllFromIndex(index, value);
    });
  } catch (error) {
    console.error(`getCollectionsByIndex(${indexName}) failed:`, error);
    throw error;
  }
}

/**
 * Save collection (create or update)
 *
 * @param {Object} collection - Collection object
 * @returns {Promise<string>} Collection ID
 */
export async function saveCollection(collection) {
  try {
    return await withTransaction(['collections'], 'readwrite', async (tx) => {
      const store = tx.objectStore('collections');
      return await putInStore(store, collection);
    });
  } catch (error) {
    if (error instanceof QuotaExceededError) {
      throw error; // Propagate quota errors to caller
    }
    console.error('saveCollection failed:', error);
    throw error;
  }
}

/**
 * Change a collection's own record (not its folders or tabs)
 *
 * Reads and writes in one transaction, so a change made elsewhere at the same time is
 * never overwritten with an older copy.
 *
 * @param {string} id - Collection ID
 * @param {function(Object): Object} change - Gets the stored record, returns the new one
 * @returns {Promise<Object>} The new record
 * @throws {Error} If the collection does not exist
 */
export async function changeCollection(id, change) {
  try {
    return await withTransaction(['collections'], 'readwrite', async (tx) => {
      const store = tx.objectStore('collections');
      const existing = await getFromStore(store, id);
      if (!existing) {
        throw new Error(`Collection not found: ${id}`);
      }

      const updated = change(existing);
      await putInStore(store, updated);
      return updated;
    });
  } catch (error) {
    console.error('changeCollection failed:', error);
    throw error;
  }
}

/**
 * Save a new collection with all of its folders, tabs and tasks in a single transaction
 * Either everything is stored or nothing is
 *
 * @param {Object} data
 * @param {Object} data.collection - Collection record
 * @param {Array<Object>} data.folders - Folder records
 * @param {Array<Object>} data.tabs - Tab records
 * @param {Array<Object>} [data.tasks] - Task records
 * @returns {Promise<void>}
 */
export async function saveCompleteCollection({ collection, folders, tabs, tasks = [] }) {
  try {
    await withTransaction(['collections', 'folders', 'tabs', 'tasks'], 'readwrite', async (tx) => {
      await putInStore(tx.objectStore('collections'), collection);
      for (const folder of folders) await putInStore(tx.objectStore('folders'), folder);
      for (const tab of tabs) await putInStore(tx.objectStore('tabs'), tab);
      for (const task of tasks) await putInStore(tx.objectStore('tasks'), task);
    });
  } catch (error) {
    console.error('saveCompleteCollection failed:', error);
    throw error;
  }
}

/**
 * Change a collection together with its folders and tabs in a single transaction
 *
 * `plan` decides on what is stored at that moment, so it cannot undo a note that was just
 * added or bring back something that was just deleted. It must be synchronous.
 *
 * @param {string} collectionId - Collection ID
 * @param {function({collection: Object, folders: Array, tabs: Array}): (Object|null)} plan -
 *   Returns `{ collection, savedFolders, savedTabs, deletedFolderIds, deletedTabIds }` (all
 *   optional), or null to change nothing
 * @returns {Promise<Object|null>} What `plan` returned; null if the collection does not exist
 */
export async function changeCompleteCollection(collectionId, plan) {
  try {
    return await withTransaction(['collections', 'folders', 'tabs'], 'readwrite', async (tx) => {
      const collectionStore = tx.objectStore('collections');
      const folderStore = tx.objectStore('folders');
      const tabStore = tx.objectStore('tabs');

      const collection = await getFromStore(collectionStore, collectionId);
      if (!collection) return null;

      const changes = plan({ collection, ...await readFoldersAndTabs(tx, collectionId) });
      if (!changes) return null;

      if (changes.collection) await putInStore(collectionStore, changes.collection);
      for (const folder of changes.savedFolders ?? []) await putInStore(folderStore, folder);
      for (const tab of changes.savedTabs ?? []) await putInStore(tabStore, tab);
      for (const id of changes.deletedTabIds ?? []) await deleteFromStore(tabStore, id);
      for (const id of changes.deletedFolderIds ?? []) await deleteFromStore(folderStore, id);

      return changes;
    });
  } catch (error) {
    console.error('changeCompleteCollection failed:', error);
    throw error;
  }
}

/**
 * Read the folders and tabs of a collection
 *
 * A tab belongs to the collection of its folder. `collectionId` decides for the others
 * (ungrouped tabs, or a folder that no longer exists).
 *
 * @param {IDBTransaction} tx - Transaction that includes the folders and tabs stores
 * @param {string} collectionId - Collection ID
 * @returns {Promise<{folders: Array<Object>, tabs: Array<Object>}>}
 */
async function readFoldersAndTabs(tx, collectionId) {
  const folderStore = tx.objectStore('folders');
  const tabStore = tx.objectStore('tabs');

  const folders = await getAllFromIndex(folderStore.index('collectionId'), collectionId);
  const folderIds = new Set(folders.map(folder => folder.id));
  const tabs = [];

  for (const folder of folders) {
    tabs.push(...await getAllFromIndex(tabStore.index('folderId'), folder.id));
  }

  for (const tab of await getAllFromIndex(tabStore.index('collectionId'), collectionId)) {
    if (folderIds.has(tab.folderId)) continue; // Read above
    const otherFolder = tab.folderId ? await getFromStore(folderStore, tab.folderId) : null;
    if (!otherFolder) tabs.push(tab);
  }

  return { folders, tabs };
}

/**
 * Delete collection with cascade delete
 * Deletes all folders, tabs, and tasks belonging to collection
 *
 * @param {string} id - Collection ID
 * @returns {Promise<void>}
 */
export async function deleteCollection(id) {
  try {
    await withTransaction(['collections', 'folders', 'tabs', 'tasks'], 'readwrite', async (tx) => {
      // 1. Delete all folders and tabs, also those that are in no folder
      const { folders, tabs } = await readFoldersAndTabs(tx, id);
      for (const tab of tabs) await deleteFromStore(tx.objectStore('tabs'), tab.id);
      for (const folder of folders) await deleteFromStore(tx.objectStore('folders'), folder.id);

      // 2. Delete all tasks in collection
      const taskStore = tx.objectStore('tasks');
      const taskIndex = taskStore.index('collectionId');
      const tasks = await getAllFromIndex(taskIndex, id);

      for (const task of tasks) {
        await deleteFromStore(taskStore, task.id);
      }

      // 3. Delete collection
      const collectionStore = tx.objectStore('collections');
      await deleteFromStore(collectionStore, id);
    });
  } catch (error) {
    console.error('deleteCollection failed:', error);
    throw error;
  }
}

/**
 * Delete folders and tabs whose collection no longer exists
 *
 * Deleting a collection used to leave its ungrouped tabs behind, and tabs opened later in the
 * same window were still saved under it. Nothing shows them. Tabs that a task links to are kept.
 *
 * @returns {Promise<{folders: number, tabs: number}>} How many were deleted
 */
export async function deleteOrphanedCollectionData() {
  try {
    return await withTransaction(['collections', 'folders', 'tabs', 'tasks'], 'readwrite', async (tx) => {
      const folderStore = tx.objectStore('folders');
      const tabStore = tx.objectStore('tabs');

      const collectionIds = new Set((await getAllFromStore(tx.objectStore('collections'))).map(c => c.id));
      const tasks = await getAllFromStore(tx.objectStore('tasks'));
      const linkedTabIds = new Set(tasks.flatMap(task => task.tabIds ?? []));

      const allFolders = await getAllFromStore(folderStore);
      const orphanedFolders = allFolders.filter(folder => !collectionIds.has(folder.collectionId));
      const keptFolderIds = new Set(allFolders.filter(folder => collectionIds.has(folder.collectionId)).map(f => f.id));
      const orphanedTabs = (await getAllFromStore(tabStore)).filter(tab =>
        !keptFolderIds.has(tab.folderId) && !collectionIds.has(tab.collectionId) && !linkedTabIds.has(tab.id)
      );

      for (const tab of orphanedTabs) await deleteFromStore(tabStore, tab.id);
      for (const folder of orphanedFolders) await deleteFromStore(folderStore, folder.id);

      return { folders: orphanedFolders.length, tabs: orphanedTabs.length };
    });
  } catch (error) {
    console.error('deleteOrphanedCollectionData failed:', error);
    throw error;
  }
}

// ============================================================================
// FOLDERS
// ============================================================================

/**
 * Get folder by ID
 *
 * @param {string} id - Folder ID
 * @returns {Promise<Object|null>} Folder or null if not found
 */
export async function getFolder(id) {
  try {
    const result = await withTransaction(['folders'], 'readonly', async (tx) => {
      const store = tx.objectStore('folders');
      return await getFromStore(store, id);
    });
    return result || null;
  } catch (error) {
    console.error('getFolder failed:', error);
    throw error;
  }
}

/**
 * Get all folders for a collection
 *
 * @param {string} collectionId - Collection ID
 * @returns {Promise<Array>} Folders in collection
 */
export async function getFoldersByCollection(collectionId) {
  try {
    return await withTransaction(['folders'], 'readonly', async (tx) => {
      const store = tx.objectStore('folders');
      const index = store.index('collectionId');
      return await getAllFromIndex(index, collectionId);
    });
  } catch (error) {
    console.error('getFoldersByCollection failed:', error);
    throw error;
  }
}

/**
 * Save folder (create or update)
 *
 * @param {Object} folder - Folder object
 * @returns {Promise<string>} Folder ID
 */
export async function saveFolder(folder) {
  try {
    return await withTransaction(['folders'], 'readwrite', async (tx) => {
      const store = tx.objectStore('folders');
      return await putInStore(store, folder);
    });
  } catch (error) {
    if (error instanceof QuotaExceededError) {
      throw error;
    }
    console.error('saveFolder failed:', error);
    throw error;
  }
}

/**
 * Delete folder with cascade delete
 * Deletes all tabs in folder
 *
 * @param {string} id - Folder ID
 * @returns {Promise<void>}
 */
export async function deleteFolder(id) {
  try {
    await withTransaction(['folders', 'tabs'], 'readwrite', async (tx) => {
      // 1. Get all tabs in folder
      const tabStore = tx.objectStore('tabs');
      const tabIndex = tabStore.index('folderId');
      const tabs = await getAllFromIndex(tabIndex, id);

      // 2. Delete all tabs
      for (const tab of tabs) {
        await deleteFromStore(tabStore, tab.id);
      }

      // 3. Delete folder
      const folderStore = tx.objectStore('folders');
      await deleteFromStore(folderStore, id);
    });
  } catch (error) {
    console.error('deleteFolder failed:', error);
    throw error;
  }
}

// ============================================================================
// TABS
// ============================================================================

/**
 * Get tab by ID
 *
 * @param {string} id - Tab ID
 * @returns {Promise<Object|null>} Tab or null if not found
 */
export async function getTab(id) {
  try {
    const result = await withTransaction(['tabs'], 'readonly', async (tx) => {
      const store = tx.objectStore('tabs');
      return await getFromStore(store, id);
    });
    return result || null;
  } catch (error) {
    console.error('getTab failed:', error);
    throw error;
  }
}

/**
 * Get all tabs for a folder
 *
 * @param {string} folderId - Folder ID
 * @returns {Promise<Array>} Tabs in folder
 */
export async function getTabsByFolder(folderId) {
  try {
    return await withTransaction(['tabs'], 'readonly', async (tx) => {
      const store = tx.objectStore('tabs');
      const index = store.index('folderId');
      return await getAllFromIndex(index, folderId);
    });
  } catch (error) {
    console.error('getTabsByFolder failed:', error);
    throw error;
  }
}

/**
 * Get all tabs
 *
 * @returns {Promise<Array>} All tabs
 */
export async function getAllTabs() {
  try {
    return await withTransaction(['tabs'], 'readonly', async (tx) => {
      const store = tx.objectStore('tabs');
      return await getAllFromStore(store);
    });
  } catch (error) {
    console.error('getAllTabs failed:', error);
    throw error;
  }
}

/**
 * Save tab (create or update)
 *
 * @param {Object} tab - Tab object
 * @returns {Promise<string>} Tab ID
 */
export async function saveTab(tab) {
  try {
    return await withTransaction(['tabs'], 'readwrite', async (tx) => {
      const store = tx.objectStore('tabs');
      return await putInStore(store, tab);
    });
  } catch (error) {
    if (error instanceof QuotaExceededError) {
      throw error;
    }
    console.error('saveTab failed:', error);
    throw error;
  }
}

/**
 * Delete tab
 * No cascade (tabs are leaf nodes)
 *
 * @param {string} id - Tab ID
 * @returns {Promise<void>}
 */
export async function deleteTab(id) {
  try {
    await withTransaction(['tabs'], 'readwrite', async (tx) => {
      const store = tx.objectStore('tabs');
      await deleteFromStore(store, id);
    });
  } catch (error) {
    console.error('deleteTab failed:', error);
    throw error;
  }
}

// ============================================================================
// TASKS
// ============================================================================

/**
 * Get task by ID
 *
 * @param {string} id - Task ID
 * @returns {Promise<Object|null>} Task or null if not found
 */
export async function getTask(id) {
  try {
    const result = await withTransaction(['tasks'], 'readonly', async (tx) => {
      const store = tx.objectStore('tasks');
      return await getFromStore(store, id);
    });
    return result || null;
  } catch (error) {
    console.error('getTask failed:', error);
    throw error;
  }
}

/**
 * Get all tasks
 *
 * @returns {Promise<Array>} All tasks
 */
export async function getAllTasks() {
  try {
    return await withTransaction(['tasks'], 'readonly', async (tx) => {
      const store = tx.objectStore('tasks');
      return await getAllFromStore(store);
    });
  } catch (error) {
    console.error('getAllTasks failed:', error);
    throw error;
  }
}

/**
 * Get all tasks for a collection
 *
 * @param {string} collectionId - Collection ID
 * @returns {Promise<Array>} Tasks in collection
 */
export async function getTasksByCollection(collectionId) {
  try {
    return await withTransaction(['tasks'], 'readonly', async (tx) => {
      const store = tx.objectStore('tasks');
      const index = store.index('collectionId');
      return await getAllFromIndex(index, collectionId);
    });
  } catch (error) {
    console.error('getTasksByCollection failed:', error);
    throw error;
  }
}

/**
 * Get tasks by index
 * Generic query helper for any index
 *
 * IndexedDB does not index values that are not keys, such as the null of tasks without a
 * collection. Asked for null it returns everything that is indexed, so these are filtered here.
 *
 * @param {string} indexName - Index name (collectionId, status, priority, dueDate, tags, createdAt)
 * @param {*} value - Value to match
 * @returns {Promise<Array>} Matching tasks
 */
export async function getTasksByIndex(indexName, value) {
  try {
    if (value === null) {
      return (await getAllTasks()).filter(task => (task[indexName] ?? null) === null);
    }

    return await withTransaction(['tasks'], 'readonly', async (tx) => {
      const store = tx.objectStore('tasks');
      const index = store.index(indexName);
      return await getAllFromIndex(index, value);
    });
  } catch (error) {
    console.error(`getTasksByIndex(${indexName}) failed:`, error);
    throw error;
  }
}

/**
 * Save task (create or update)
 *
 * @param {Object} task - Task object
 * @returns {Promise<string>} Task ID
 */
export async function saveTask(task) {
  try {
    return await withTransaction(['tasks'], 'readwrite', async (tx) => {
      const store = tx.objectStore('tasks');
      return await putInStore(store, task);
    });
  } catch (error) {
    if (error instanceof QuotaExceededError) {
      throw error;
    }
    console.error('saveTask failed:', error);
    throw error;
  }
}

/**
 * Save multiple tasks in a single transaction
 *
 * @param {Array<Object>} tasks - Array of task objects
 * @returns {Promise<void>}
 */
export async function saveTasks(tasks) {
  try {
    await withTransaction(['tasks'], 'readwrite', async (tx) => {
      const store = tx.objectStore('tasks');
      for (const task of tasks) await putInStore(store, task);
    });
  } catch (error) {
    console.error('saveTasks failed:', error);
    throw error;
  }
}

/**
 * Changes tasks in one transaction, so that no other change can come in between
 *
 * @param {function(Array): Array} change - Gets all tasks and returns the ones to store. Must not wait for anything
 * @returns {Promise<void>}
 */
export async function changeTasks(change) {
  try {
    await withTransaction(['tasks'], 'readwrite', async (tx) => {
      const store = tx.objectStore('tasks');
      for (const task of change(await getAllFromStore(store))) await putInStore(store, task);
    });
  } catch (error) {
    console.error('changeTasks failed:', error);
    throw error;
  }
}

/**
 * Delete task
 * No cascade (tasks don't own tabs)
 *
 * @param {string} id - Task ID
 * @returns {Promise<void>}
 */
export async function deleteTask(id) {
  try {
    await withTransaction(['tasks'], 'readwrite', async (tx) => {
      const store = tx.objectStore('tasks');
      await deleteFromStore(store, id);
    });
  } catch (error) {
    console.error('deleteTask failed:', error);
    throw error;
  }
}

// ============================================================================
// CLOSED TABS
// ============================================================================

/**
 * Get what the extension has closed
 *
 * @param {Object} [options]
 * @param {number} [options.since] - Timestamp: only what was closed then or later
 * @returns {Promise<Array>} Closed tabs, the oldest first
 */
export async function getAllClosedTabs({ since = 0 } = {}) {
  // The IDs start with the time, so the others are not read
  const keys = IDBKeyRange.lowerBound(String(since));
  return withTransaction(['closedTabs'], 'readonly', tx => getAllFromStore(tx.objectStore('closedTabs'), keys));
}

/**
 * Save closed tabs (create or update)
 *
 * @param {Array<Object>} closedTabs
 * @returns {Promise<void>}
 */
export async function saveClosedTabs(closedTabs) {
  await withTransaction(['closedTabs'], 'readwrite', tx => (
    Promise.all(closedTabs.map(closedTab => putInStore(tx.objectStore('closedTabs'), closedTab)))
  ));
}

/**
 * Delete closed tabs
 *
 * @param {Array<string>} ids
 * @returns {Promise<void>}
 */
export async function deleteClosedTabs(ids) {
  await withTransaction(['closedTabs'], 'readwrite', tx => (
    Promise.all(ids.map(id => deleteFromStore(tx.objectStore('closedTabs'), id)))
  ));
}

/**
 * Delete all closed tabs
 *
 * @returns {Promise<void>}
 */
export async function deleteAllClosedTabs() {
  await withTransaction(['closedTabs'], 'readwrite', tx => { tx.objectStore('closedTabs').clear(); });
}

/**
 * Change closed tabs, in the same transaction that reads them
 *
 * @param {function(Object): Object} change - Gets each closed tab. Returns the same object if nothing has changed
 * @returns {Promise<void>}
 */
export async function changeClosedTabs(change) {
  await withTransaction(['closedTabs'], 'readwrite', async (tx) => {
    const store = tx.objectStore('closedTabs');
    for (const closedTab of await getAllFromStore(store)) {
      const changed = change(closedTab);
      if (changed !== closedTab) await putInStore(store, changed);
    }
  });
}

/**
 * Delete the oldest closed tabs
 *
 * @param {Object} options
 * @param {number} options.before - Timestamp: all that were closed earlier
 * @param {number} options.maxCount - How many of the others may stay
 * @returns {Promise<void>}
 */
export async function pruneClosedTabs({ before, maxCount }) {
  await withTransaction(['closedTabs'], 'readwrite', async (tx) => {
    const store = tx.objectStore('closedTabs');
    // The IDs start with the time, so this works without reading what is stored
    await deleteFromStore(store, IDBKeyRange.upperBound(String(before)));
    const ids = await getAllKeysFromStore(store);
    if (ids.length > maxCount) await deleteFromStore(store, IDBKeyRange.upperBound(ids[ids.length - maxCount - 1]));
  });
}

// ============================================================================
// BATCH OPERATIONS
// ============================================================================

/**
 * Save multiple tabs in a single transaction
 * Useful for bulk updates or folder operations
 *
 * @param {Array<Object>} tabs - Array of tab objects
 * @returns {Promise<Array<string>>} Array of tab IDs
 */
export async function saveTabs(tabs) {
  try {
    return await withTransaction(['tabs'], 'readwrite', async (tx) => {
      const store = tx.objectStore('tabs');
      const ids = [];

      for (const tab of tabs) {
        const id = await putInStore(store, tab);
        ids.push(id);
      }

      return ids;
    });
  } catch (error) {
    if (error instanceof QuotaExceededError) {
      throw error;
    }
    console.error('saveTabs failed:', error);
    throw error;
  }
}

/**
 * Save multiple folders in a single transaction
 * Useful for collection operations
 *
 * @param {Array<Object>} folders - Array of folder objects
 * @returns {Promise<Array<string>>} Array of folder IDs
 */
export async function saveFolders(folders) {
  try {
    return await withTransaction(['folders'], 'readwrite', async (tx) => {
      const store = tx.objectStore('folders');
      const ids = [];

      for (const folder of folders) {
        const id = await putInStore(store, folder);
        ids.push(id);
      }

      return ids;
    });
  } catch (error) {
    if (error instanceof QuotaExceededError) {
      throw error;
    }
    console.error('saveFolders failed:', error);
    throw error;
  }
}

/**
 * Get complete collection hierarchy
 * Returns collection with nested folders and tabs
 *
 * @param {string} collectionId - Collection ID
 * @returns {Promise<Object|null>} Collection with folders and tabs, or null
 */
export async function getCompleteCollection(collectionId) {
  try {
    return await withTransaction(['collections', 'folders', 'tabs', 'tasks'], 'readonly', async (tx) => {
      // Get collection
      const collectionStore = tx.objectStore('collections');
      const collection = await getFromStore(collectionStore, collectionId);

      if (!collection) {
        return null;
      }

      // Get folders and tabs
      const { folders, tabs } = await readFoldersAndTabs(tx, collectionId);
      tabs.sort((a, b) => a.position - b.position);

      for (const folder of folders) {
        folder.tabs = tabs.filter(tab => tab.folderId === folder.id);
      }

      // Tabs in no folder keep their window-level ordering
      const ungroupedTabs = tabs.filter(tab => !folders.some(folder => folder.id === tab.folderId));

      // Get tasks for this collection
      const taskStore = tx.objectStore('tasks');
      const taskIndex = taskStore.index('collectionId');
      const tasks = await getAllFromIndex(taskIndex, collectionId);

      // Sort folders by position
      folders.sort((a, b) => a.position - b.position);

      return {
        ...collection,
        folders,
        ungroupedTabs,
        // Flat array of ALL tabs for dashboard compatibility
        tabs: [...folders.flatMap(folder => folder.tabs), ...ungroupedTabs],
        tasks // Tasks array for dashboard compatibility
      };
    });
  } catch (error) {
    console.error('getCompleteCollection failed:', error);
    throw error;
  }
}

/**
 * Find the saved tab that stands for an open Chrome tab
 *
 * Two collections can hold the same tab, for example after it was moved out of the window of a
 * collection with tracking turned off. The one that is open in the tab's window comes first.
 *
 * @param {number} chromeTabId - Chrome tab ID
 * @param {number} [windowId] - Window that the Chrome tab is in now
 * @returns {Promise<Object|null>} Tab with matching tabId, or null
 */
export async function findTabByRuntimeId(chromeTabId, windowId) {
  try {
    return await withTransaction(['collections', 'tabs'], 'readonly', async (tx) => {
      const matches = await getAllFromIndex(tx.objectStore('tabs').index('tabId'), chromeTabId);

      for (const tab of matches) {
        const collection = tab.collectionId && await getFromStore(tx.objectStore('collections'), tab.collectionId);
        if (collection && collection.isActive && collection.windowId === windowId) return tab;
      }

      return matches[0] ?? null;
    });
  } catch (error) {
    console.error('findTabByRuntimeId failed:', error);
    throw error;
  }
}

/**
 * @file collectionExportBuilder - Shared utility for building collection export data
 *
 * @description
 * Provides a single source of truth for transforming collections into export format.
 * Used by both ExportImportService (for full backups) and CollectionExportService
 * (for individual collection exports) to ensure consistent export structure.
 *
 * This utility encapsulates:
 * - Collection data transformation
 * - Folder/tab structure building
 * - Task tab reference conversion
 * - Export format consistency
 *
 * @module services/utils/collectionExportBuilder
 *
 * @architecture
 * - Layer: Utility Service (Pure transformation)
 * - Dependencies: storage-queries (data fetching)
 * - Used By: ExportImportService, CollectionExportService
 * - Pattern: Shared utility for DRY principle
 */

import { getAllCollections, getAllTasks, getCompleteCollection, getTab } from './storage-queries.js';

/**
 * Build export data for a single collection.
 *
 * Transforms a collection with all its folders, tabs, and tasks into
 * portable export format. This is the single source of truth for
 * collection export structure.
 *
 * @param {string} collectionId - Collection ID to export
 * @param {Object} [options] - Export options
 * @param {boolean} [options.includeTasks=true] - Include tasks in export
 * @param {boolean} [options.includeSettings=true] - Include collection settings
 * @param {boolean} [options.includeMetadata=false] - Include timestamps, and the order that the
 *   user has given the tasks
 *
 * @returns {Promise<Object>} Export data structure
 * @returns {string} return.name - Collection name
 * @returns {string} return.description - Collection description
 * @returns {string} return.icon - Collection icon
 * @returns {string} return.color - Collection color
 * @returns {string[]} return.tags - Collection tags
 * @returns {Object} [return.settings] - Collection settings (if includeSettings)
 * @returns {Object} [return.metadata] - Timestamps (if includeMetadata)
 * @returns {Object[]} return.folders - Folders with nested tabs
 * @returns {Object[]} [return.ungroupedTabs] - Tabs without folders
 * @returns {Object[]} [return.tasks] - Tasks with tab references
 *
 * @throws {Error} If collection not found
 *
 * @example
 * const exportData = await buildCollectionExport('col_123', {
 *   includeTasks: true,
 *   includeSettings: true
 * });
 */
export async function buildCollectionExport(collectionId, options = {}) {
  // Default options
  const opts = {
    includeTasks: options.includeTasks !== false, // default true
    includeSettings: options.includeSettings !== false, // default true
    includeMetadata: options.includeMetadata === true // default false
  };

  // Get complete collection with folders and tabs
  const collection = await getCompleteCollection(collectionId);
  if (!collection) {
    throw new Error(`Collection not found: ${collectionId}`);
  }

  // Start with collection metadata
  const exportData = {
    name: collection.name,
    description: collection.description,
    icon: collection.icon,
    color: collection.color,
    tags: collection.tags || []
  };

  // Include settings if requested
  if (opts.includeSettings && collection.settings) {
    exportData.settings = collection.settings;
  }

  // Include metadata timestamps if requested
  if (opts.includeMetadata && collection.metadata) {
    exportData.metadata = {
      createdAt: collection.metadata.createdAt,
      lastAccessed: collection.metadata.lastAccessed
    };
  }

  // Process folders with tabs
  const folders = collection.folders || [];
  const ungroupedTabs = collection.ungroupedTabs || [];

  // Sort folders by position
  folders.sort((a, b) => a.position - b.position);

  // Build folders array with nested tabs
  exportData.folders = folders.map(folder => ({
    name: folder.name,
    color: folder.color,
    collapsed: folder.collapsed || false,
    position: folder.position,
    tabs: (folder.tabs || []).map(tab => ({
      url: tab.url,
      title: tab.title,
      favicon: tab.favicon,
      note: tab.note,
      position: tab.position,
      isPinned: tab.isPinned || false
    }))
  }));

  // Export ungrouped tabs if present
  if (ungroupedTabs.length > 0) {
    ungroupedTabs.sort((a, b) => a.position - b.position);
    exportData.ungroupedTabs = ungroupedTabs.map(tab => ({
      url: tab.url,
      title: tab.title,
      favicon: tab.favicon,
      note: tab.note,
      position: tab.position,
      isPinned: tab.isPinned || false
    }));
  }

  // Include tasks if requested
  if (opts.includeTasks) {
    const tasks = collection.tasks || [];

    if (tasks.length > 0) {
      exportData.tasks = tasks.map(task => ({
        ...describeTask(task, opts.includeMetadata),
        // Tab IDs are different after an import, so tabs are named by their place in the file
        tabReferences: convertTabIdsToReferences(task.tabIds || [], folders, ungroupedTabs)
      }));
    }
  }

  return exportData;
}

/**
 * Build export data for the tasks that belong to no collection.
 *
 * For full backups. The tabs of a task are exported as pages with address and title: there is no
 * collection in the file that they could be found in.
 *
 * @returns {Promise<Object[]>} Tasks with timestamps
 */
export async function buildUncategorizedTasksExport() {
  const collectionIds = new Set((await getAllCollections()).map(collection => collection.id));
  const tasks = (await getAllTasks()).filter(task => !collectionIds.has(task.collectionId));
  const exports = [];

  for (const task of tasks) {
    const taskExport = describeTask(task, true);

    if (taskExport.tabSnapshots.length === 0) {
      const tabs = await Promise.all((task.tabIds || []).map(getTab));
      taskExport.tabSnapshots = tabs.filter(Boolean).map(({ url, title }) => ({ url, title }));
    }

    exports.push(taskExport);
  }

  return exports;
}

/**
 * Everything about a task except its place in a collection.
 *
 * `tabSnapshots` are the linked pages (`tabReferences` of the stored task, see tab-snapshot.js).
 * In the file, the name `tabReferences` was already taken by the links to tabs of the collection.
 *
 * @private
 * @param {Object} task - Stored task
 * @param {boolean} includeMetadata - Include timestamps and position
 * @returns {Object} Export data
 */
function describeTask(task, includeMetadata) {
  return {
    summary: task.summary,
    notes: task.notes,
    status: task.status,
    priority: task.priority,
    dueDate: task.dueDate,
    tags: task.tags || [],
    comments: task.comments || [],
    // Without the id of the open tab, which belongs to another page after a restart
    tabSnapshots: (task.tabReferences || []).map(({ url, title, favIconUrl, associatedAt }) =>
      ({ url, title, favIconUrl, associatedAt })),
    ...(includeMetadata && {
      createdAt: task.createdAt,
      completedAt: task.completedAt,
      position: task.position
    })
  };
}

/**
 * Build export data for multiple collections.
 *
 * Efficiently exports multiple collections by reusing the single
 * collection export logic.
 *
 * @param {string[]} collectionIds - Array of collection IDs
 * @param {Object} [options] - Export options (same as buildCollectionExport)
 * @returns {Promise<Object[]>} Array of export data structures
 * @throws {Error} If one of them cannot be read: a file that lacks it would look complete
 */
export async function buildMultipleCollectionExports(collectionIds, options = {}) {
  const exports = [];

  for (const collectionId of collectionIds) {
    exports.push(await buildCollectionExport(collectionId, options));
  }

  return exports;
}

/**
 * Convert tab IDs to folder/tab index references with fallback identifiers.
 *
 * Tasks reference tabs by ID in storage, but exports use indices for portability.
 * This function maps tab IDs to reference objects for recovery if indices change.
 *
 * THIS IS THE SINGLE SOURCE OF TRUTH for tab reference conversion.
 *
 * @param {string[]} tabIds - Array of tab IDs
 * @param {Object[]} folders - Folders with tabs (already loaded)
 * @param {Object[]} [ungroupedTabs] - Tabs in no folder (already loaded)
 * @returns {Object[]} Array of {folderIndex, tabIndex, url, title} references. folderIndex is
 *   null for a tab in no folder
 *
 * @example
 * // Input: ['tab_123', 'tab_456']
 * // Output: [
 * //   {folderIndex: 0, tabIndex: 2, url: 'https://a.com', title: 'Page A'},
 * //   {folderIndex: 1, tabIndex: 0, url: 'https://b.com', title: 'Page B'}
 * // ]
 */
export function convertTabIdsToReferences(tabIds, folders, ungroupedTabs = []) {
  const places = new Map();
  const addPlaces = (tabs, folderIndex) => (tabs || []).forEach((tab, tabIndex) =>
    places.set(tab.id, { folderIndex, tabIndex, url: tab.url, title: tab.title }));

  folders.forEach((folder, folderIndex) => addPlaces(folder.tabs, folderIndex));
  addPlaces(ungroupedTabs, null);

  return tabIds.filter(tabId => places.has(tabId)).map(tabId => places.get(tabId));
}

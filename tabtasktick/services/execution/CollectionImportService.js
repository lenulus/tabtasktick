/**
 * @file CollectionImportService - Collection import from JSON
 *
 * @description
 * CollectionImportService handles importing collections from portable JSON format.
 * Validates schema, generates new UUIDs, resolves conflicts, and creates collections
 * with folders, tabs, and tasks in IndexedDB.
 *
 * Import Process:
 * 1. Parse the JSON and check its structure and version
 * 2. Build all records of a collection: folders, tabs and tasks with new IDs, names that are not
 *    taken yet, and task links turned from places in the file back into tab IDs
 * 3. Store them in one transaction, as a saved collection (isActive=false)
 *
 * So a collection is imported completely or not at all, and nothing is stored or deleted before
 * its data has been checked.
 *
 * What the file may contain:
 * - Duplicate names: Append " (imported)" or " (imported 2)" etc.
 * - Values that are missing or of the wrong kind: use the default and add a warning
 * - Tabs with an address that must not be opened (see isImportableUrl): skipped with a warning
 * - Task links to a tab that is not in the file: removed with a warning
 * - A collection without a name: listed in `errors`, the others are imported
 *
 * @module services/execution/CollectionImportService
 *
 * @architecture
 * - Layer: Execution Service
 * - Dependencies: CollectionService, FolderService, TabService, TaskService (records),
 *   storage-queries (storing), ProgressiveSyncService (replace mode)
 * - Used By: Background message handlers, ExportImportService (backups)
 *
 * @example
 * // Import collections from JSON string
 * import * as CollectionImportService from './services/execution/CollectionImportService.js';
 *
 * const result = await CollectionImportService.importCollections(jsonString, {
 *   mode: 'merge',
 *   importTasks: true
 * });
 *
 * console.log(`Imported ${result.imported.length} collections`);
 * console.log(`Errors: ${result.errors.length}`);
 */

import { buildCollection, deleteCollection } from './CollectionService.js';
import { buildFolder } from './FolderService.js';
import { buildTab, MAX_NOTE_LENGTH } from './TabService.js';
import { buildTask, VALID_PRIORITIES, VALID_STATUSES } from './TaskService.js';
import { untrackCollection } from './ProgressiveSyncService.js';
import { FOLDER_COLORS } from '../utils/collectionWindow.js';
import { isSystemTab } from '../utils/windowCreation.js';
import { getAllCollections, getAllTasks, saveCompleteCollection, saveTasks } from '../utils/storage-queries.js';

/**
 * Supported export format versions
 *
 * Version History:
 * - 1.0: Initial format (folders with tabs, tasks)
 * - 1.1: Added ungroupedTabs field for tabs without folders. Later additions, which older versions
 *   of the extension skip: tabSnapshots, and tasks that belong to no collection
 * @constant
 */
const SUPPORTED_VERSIONS = ['1.0', '1.1'];

/**
 * Chrome tab ID that no tab has (chrome.tabs.TAB_ID_NONE)
 * @constant
 */
const NO_OPEN_TAB = -1;

/**
 * Import collections from JSON data.
 *
 * Parses JSON, validates schema, generates new UUIDs, resolves conflicts,
 * and creates collections with all their data in IndexedDB.
 *
 * Options:
 * - mode: 'merge' (add to existing) or 'replace' (delete the existing ones once all collections in
 *   the file are stored; if one of them fails, nothing is deleted)
 * - importTasks: Include tasks (default: true)
 * - importSettings: Include settings (default: true)
 *
 * @param {string|Object} data - JSON string or parsed object. Backups also have `tasks`: tasks
 *   that belong to no collection
 * @param {Object} [options] - Import options
 * @param {string} [options.mode='merge'] - Import mode: 'merge' or 'replace'
 * @param {boolean} [options.importTasks=true] - Import tasks
 * @param {boolean} [options.importSettings=true] - Import settings
 *
 * @returns {Promise<Object>} Import result
 * @returns {Object[]} return.imported - Successfully imported collection IDs and names
 * @returns {Object[]} return.errors - Import errors per collection
 * @returns {Object} return.stats - Import statistics
 *
 * @throws {Error} If JSON is invalid
 * @throws {Error} If schema version unsupported
 *
 * @example
 * // Import from JSON string
 * const result = await importCollections(jsonString, { mode: 'merge' });
 * console.log(`Imported: ${result.imported.length}, Errors: ${result.errors.length}`);
 *
 * @example
 * // Import without tasks
 * const result = await importCollections(jsonData, {
 *   mode: 'merge',
 *   importTasks: false
 * });
 */
export async function importCollections(data, options = {}) {
  // Default options
  const opts = {
    mode: options.mode || 'merge',
    importTasks: options.importTasks !== false,
    importSettings: options.importSettings !== false
  };

  // Parse JSON if string
  let importDoc;
  try {
    importDoc = typeof data === 'string' ? JSON.parse(data) : data;
  } catch (error) {
    throw new Error(`Invalid JSON: ${error.message}`);
  }

  // Validate schema
  validateSchema(importDoc);

  // In replace mode the names of the existing collections become free
  const existingCollections = await getAllCollections();
  const isReplacing = opts.mode === 'replace';
  const takenNames = new Set(isReplacing ? [] : existingCollections.map(c => c.name));

  const results = {
    imported: [],
    errors: [],
    stats: {
      collectionsImported: 0,
      foldersImported: 0,
      tabsImported: 0,
      tasksImported: 0,
      warnings: []
    }
  };

  for (const collectionData of importDoc.collections) {
    try {
      const { records, warnings } = buildCollectionRecords(collectionData, takenNames, opts);
      await saveCompleteCollection(records);

      const { collection, folders, tabs, tasks } = records;
      takenNames.add(collection.name);
      results.imported.push({ id: collection.id, name: collection.name });
      results.stats.collectionsImported++;
      results.stats.foldersImported += folders.length;
      results.stats.tabsImported += tabs.length;
      results.stats.tasksImported += tasks.length;
      results.stats.warnings.push(...warnings);
    } catch (error) {
      results.errors.push({
        collectionName: asText(collectionData?.name) || 'Unknown',
        error: error.message
      });
    }
  }

  if (opts.importTasks && Array.isArray(importDoc.tasks)) {
    const { tasks, warnings } = await buildUncategorizedTasks(importDoc.tasks);
    await saveTasks(tasks);
    results.stats.tasksImported += tasks.length;
    results.stats.warnings.push(...warnings);
  }

  if (isReplacing) {
    if (results.errors.length === 0) {
      for (const { id } of existingCollections) {
        await untrackCollection(id);
        await deleteCollection(id);
      }
    } else {
      results.stats.warnings.push('Existing collections were kept because some could not be imported');
    }
  }

  return results;
}

/**
 * Build all records of one collection.
 *
 * @private
 * @param {Object} data - Collection data from the import file
 * @param {Set<string>} takenNames - Names that other collections have
 * @param {Object} options - Import options
 * @returns {{records: {collection: Object, folders: Object[], tabs: Object[], tasks: Object[]}, warnings: string[]}}
 * @throws {Error} If the collection has no name
 */
function buildCollectionRecords(data, takenNames, options) {
  const wantedName = asText(data?.name).trim();
  if (!wantedName) {
    throw new Error('Collection name is required');
  }

  const warnings = [];
  const collection = buildCollection({
    name: resolveNameConflict(wantedName, takenNames),
    description: asText(data.description),
    icon: asText(data.icon),
    color: asText(data.color),
    tags: asTags(data.tags),
    settings: options.importSettings ? asSettings(data.settings) : undefined,
    metadata: {
      createdAt: asTime(data.metadata?.createdAt),
      lastAccessed: asTime(data.metadata?.lastAccessed)
    }
  });

  const folders = [];
  const tabs = [];
  const tabAt = new Map(); // "folderIndex-tabIndex" in the file -> record

  const addTabs = (list, folderIndex, folderId, folderName) => {
    asList(list).forEach((tabData, tabIndex) => {
      const url = asText(tabData?.url).trim();
      if (!isImportableUrl(url)) {
        warnings.push(`Tab ${tabIndex} in ${folderName} has no address that can be imported, skipped`);
        return;
      }

      const note = asText(tabData.note);
      if (note.length > MAX_NOTE_LENGTH) {
        warnings.push(`The note of tab ${tabIndex} in ${folderName} was cut to ${MAX_NOTE_LENGTH} characters`);
      }

      const tab = buildTab({
        collectionId: collection.id,
        folderId,
        url,
        title: asText(tabData.title).trim() || url,
        favicon: asText(tabData.favicon) || undefined,
        note: note.slice(0, MAX_NOTE_LENGTH) || undefined,
        position: asNumber(tabData.position) ?? tabIndex,
        isPinned: tabData.isPinned === true
      });

      tabs.push(tab);
      tabAt.set(`${folderIndex}-${tabIndex}`, tab);
    });
  };

  asList(data.folders).forEach((folderData, folderIndex) => {
    const name = asText(folderData?.name).trim();
    if (!name || !folderData.color) {
      warnings.push(`Folder ${folderIndex} missing required fields, skipped`);
      return;
    }

    const isKnownColor = FOLDER_COLORS.includes(folderData.color);
    if (!isKnownColor) warnings.push(`Folder "${name}" has an unknown color, grey is used`);

    const folder = buildFolder({
      collectionId: collection.id,
      name,
      color: isKnownColor ? folderData.color : 'grey',
      position: asNumber(folderData.position) ?? folderIndex,
      collapsed: folderData.collapsed === true
    });

    folders.push(folder);
    addTabs(folderData.tabs, folderIndex, folder.id, `folder "${name}"`);
  });

  addTabs(data.ungroupedTabs, null, null, 'no folder');
  collection.metadata = { ...collection.metadata, tabCount: tabs.length, folderCount: folders.length };

  const tasks = [];
  for (const taskData of options.importTasks ? asList(data.tasks) : []) {
    const summary = asText(taskData?.summary).trim();
    if (!summary) {
      warnings.push('Task missing summary, skipped');
      continue;
    }

    const tabIds = asList(taskData.tabReferences)
      .map(reference => findReferencedTab(reference, tabAt, tabs, summary, warnings)?.id)
      .filter(Boolean);

    tasks.push(buildImportedTask(taskData, { collectionId: collection.id, tabIds }, warnings));
  }

  return { records: { collection, folders, tabs, tasks }, warnings };
}

/**
 * Build the records of tasks that belong to no collection.
 *
 * A task that is still there is left as it is. A collection gets a new name when it is imported
 * twice, but two copies of a task could not be told apart.
 *
 * @private
 * @param {Object[]} taskList - Tasks from the import file
 * @returns {Promise<{tasks: Object[], warnings: string[]}>}
 */
async function buildUncategorizedTasks(taskList) {
  const warnings = [];
  const tasks = [];
  const keyOf = task => JSON.stringify([task.createdAt, task.summary]);
  const existing = new Set((await getAllTasks()).map(keyOf));

  for (const taskData of taskList) {
    const summary = asText(taskData?.summary).trim();
    if (!summary) {
      warnings.push('Task missing summary, skipped');
    } else if (!existing.has(keyOf(taskData))) {
      tasks.push(buildImportedTask(taskData, { collectionId: null, tabIds: [] }, warnings));
    }
  }

  return { tasks, warnings };
}

/**
 * Build the record of an imported task.
 *
 * @private
 * @param {Object} data - Task data from the import file, with a summary
 * @param {{collectionId: string|null, tabIds: string[]}} links - What it belongs to
 * @param {string[]} warnings - Warnings are added to this list
 * @returns {Object} Task record
 */
function buildImportedTask(data, links, warnings) {
  const oneOf = (value, values, fallback, label) => {
    if (values.includes(value)) return value;
    if (value) warnings.push(`Task "${data.summary}" has an unknown ${label}, "${fallback}" is used`);
    return fallback;
  };

  return buildTask({
    ...links,
    summary: asText(data.summary),
    notes: asText(data.notes) || undefined,
    status: oneOf(data.status, VALID_STATUSES, 'open', 'status'),
    priority: oneOf(data.priority, VALID_PRIORITIES, 'medium', 'priority'),
    dueDate: data.dueDate,
    tags: asTags(data.tags),
    comments: asList(data.comments)
      .filter(comment => asText(comment?.text).trim())
      .map(({ id, text, createdAt }) => ({
        id: asText(id) || crypto.randomUUID(),
        text,
        createdAt: asTime(createdAt) ?? Date.now()
      })),
    tabReferences: asList(data.tabSnapshots)
      .filter(page => isImportableUrl(asText(page?.url)))
      .map(({ url, title, favIconUrl, associatedAt }) => ({
        tabId: null,
        chromeTabId: NO_OPEN_TAB,
        title: asText(title) || url,
        url,
        favIconUrl: asText(favIconUrl),
        associatedAt: asTime(associatedAt) ?? Date.now()
      })),
    createdAt: asTime(data.createdAt),
    completedAt: asTime(data.completedAt),
    position: asNumber(data.position)
  });
}

/**
 * Whether a page may be opened from an imported file.
 *
 * Files are passed on, so an address is not necessarily one that the user has visited. Left out
 * are pages that consist of their address (data:, javascript:) and files on other computers:
 * Windows logs in to them with the user's name. Browser pages are kept but never opened.
 *
 * @private
 * @param {string} url
 * @returns {boolean}
 */
function isImportableUrl(url) {
  let address;
  try {
    address = new URL(url);
  } catch {
    return false;
  }

  const { protocol, host } = address;
  return ['http:', 'https:'].includes(protocol) || (protocol === 'file:' && !host) || isSystemTab(url);
}

// Values from the file, or a default if they are of the wrong kind

function asText(value) {
  return typeof value === 'string' ? value : '';
}

function asNumber(value) {
  return Number.isFinite(value) ? value : undefined;
}

function asTime(value) {
  return asNumber(value) > 0 ? value : undefined;
}

function asList(value) {
  return Array.isArray(value) ? value : [];
}

/** Tags are a list of texts. Files written by hand have them as "work, reading" */
function asTags(value) {
  const tags = typeof value === 'string' ? value.split(',') : asList(value);
  return [...new Set(tags.map(tag => asText(tag).trim()).filter(Boolean))];
}

function asSettings(value) {
  if (!value || typeof value !== 'object') return undefined;
  const { syncDebounceMs, ...settings } = value;
  const isValid = syncDebounceMs >= 0 && syncDebounceMs <= 10000;
  return isValid ? { ...settings, syncDebounceMs } : settings;
}

/**
 * Validate import schema.
 *
 * Checks for required top-level fields and version compatibility.
 *
 * @private
 * @param {Object} importDoc - Parsed import document
 * @throws {Error} If schema is invalid
 */
function validateSchema(importDoc) {
  // Check required fields
  if (!importDoc?.version) {
    throw new Error('Import file missing version field');
  }

  if (!SUPPORTED_VERSIONS.includes(importDoc.version)) {
    throw new Error(`Unsupported import version: ${importDoc.version}. Supported: ${SUPPORTED_VERSIONS.join(', ')}`);
  }

  if (!importDoc.collections || !Array.isArray(importDoc.collections)) {
    throw new Error('Import file missing collections array');
  }

  if (importDoc.collections.length === 0 && !importDoc.tasks?.length) {
    throw new Error('Import file contains no collections');
  }
}

/**
 * Resolve name conflict by appending suffix.
 *
 * If name exists, appends " (imported)" or " (imported 2)" etc.
 * until a unique name is found.
 *
 * @private
 * @param {string} name - Desired name
 * @param {Set<string>} existingNames - Set of existing names
 * @returns {string} Unique name
 *
 * @example
 * // existingNames = ['Work', 'Work (imported)']
 * // resolveNameConflict('Work', existingNames) → 'Work (imported 2)'
 */
function resolveNameConflict(name, existingNames) {
  if (!existingNames.has(name)) {
    return name;
  }

  // Try "name (imported)"
  let candidate = `${name} (imported)`;
  if (!existingNames.has(candidate)) {
    return candidate;
  }

  // Try "name (imported 2)", "name (imported 3)", etc.
  let counter = 2;
  while (existingNames.has(candidate)) {
    candidate = `${name} (imported ${counter})`;
    counter++;

    // Safety limit
    if (counter > 1000) {
      throw new Error(`Unable to resolve name conflict for "${name}"`);
    }
  }

  return candidate;
}

/**
 * Find the tab that a task refers to.
 *
 * By its place in the file, otherwise by its address: the places are wrong if the file was edited.
 *
 * @private
 * @param {{folderIndex: number|null, tabIndex: number, url: string}} reference
 * @param {Map<string, Object>} tabAt - Tab records by "folderIndex-tabIndex" in the file
 * @param {Object[]} tabs - All tab records of the collection
 * @param {string} summary - Task that has the reference, for warnings
 * @param {string[]} warnings - Warnings are added to this list
 * @returns {Object|undefined} Tab record
 */
function findReferencedTab(reference, tabAt, tabs, summary, warnings) {
  const { folderIndex, tabIndex, url } = reference ?? {};
  const place = `[${folderIndex}, ${tabIndex}]`;

  const tab = tabAt.get(`${folderIndex}-${tabIndex}`);
  if (tab) return tab;

  const sameAddress = tabs.find(candidate => candidate.url === url);
  warnings.push(sameAddress
    ? `Task "${summary}": Tab reference ${place} not found, matched by URL instead`
    : `Task "${summary}" references missing tab ${place}, reference removed`);
  return sameAddress;
}

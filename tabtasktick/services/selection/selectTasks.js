/**
 * Task Selection Service
 *
 * Filters tasks using IndexedDB indexes for efficient queries.
 * Supports compound filters (e.g., collectionId + status).
 *
 * Architecture:
 * - Selection layer (read-only, no mutations)
 * - Uses storage utilities from /services/utils/
 * - Returns Task[] arrays based on filter criteria
 *
 * @module services/selection/selectTasks
 */

import { getAllTasks, getTasksByIndex } from '../utils/storage-queries.js';
import { isOverdue } from '../utils/dueDate.js';

/**
 * Select tasks based on filter criteria
 *
 * @param {Object} filters - Filter criteria
 * @param {string} [filters.collectionId] - Filter by specific collection (null for uncategorized)
 * @param {string|string[]} [filters.status] - Status filter: 'open', 'active', 'fixed', 'abandoned' (or array)
 * @param {string|string[]} [filters.priority] - Priority filter: 'low', 'medium', 'high', 'critical' (or array)
 * @param {string[]} [filters.tags] - Array of tags (matches any)
 * @param {number} [filters.dueBefore] - Max due date timestamp
 * @param {number} [filters.dueAfter] - Min due date timestamp
 * @param {string} [filters.search] - Search in summary/notes (case-insensitive)
 * @param {string} [filters.sortBy='dueDate'] - Sort field, as for sortTasks
 * @param {string} [filters.sortOrder='asc'] - Sort direction: 'asc' or 'desc'
 * @returns {Promise<Task[]>} Filtered and sorted tasks
 *
 * @example
 * // Get all open tasks for a collection
 * const tasks = await selectTasks({
 *   collectionId: 'col_123',
 *   status: 'open'
 * });
 *
 * @example
 * // Get high priority tasks due soon
 * const urgent = await selectTasks({
 *   priority: ['high', 'critical'],
 *   dueBefore: Date.now() + (24 * 60 * 60 * 1000),
 *   sortBy: 'dueDate'
 * });
 *
 * @example
 * // Get all uncategorized tasks
 * const uncategorized = await selectTasks({
 *   collectionId: null
 * });
 */
export async function selectTasks(filters = {}) {
  const {
    collectionId = undefined,
    status = null,
    priority = null,
    tags = null,
    dueBefore = null,
    dueAfter = null,
    search = null,
    sortBy = 'dueDate',
    sortOrder = 'asc'
  } = filters;

  let tasks = [];

  // Normalize status and priority to arrays for consistent filtering
  const statusArray = status ? (Array.isArray(status) ? status : [status]) : null;
  const priorityArray = priority ? (Array.isArray(priority) ? priority : [priority]) : null;

  // Strategy: Use most selective index first
  // Priority: collectionId > status > priority > tags > all tasks

  if (collectionId !== undefined) {
    // Use collectionId index (most common filter, includes null for uncategorized)
    tasks = await getTasksByIndex('collectionId', collectionId);
  } else if (statusArray && statusArray.length === 1) {
    // Use status index (single status only)
    tasks = await getTasksByIndex('status', statusArray[0]);
  } else if (priorityArray && priorityArray.length === 1) {
    // Use priority index (single priority only)
    tasks = await getTasksByIndex('priority', priorityArray[0]);
  } else if (tags && tags.length > 0) {
    // Use tags index (multi-entry, deduplicate results)
    const tasksWithTags = [];
    for (const tag of tags) {
      const tagMatches = await getTasksByIndex('tags', tag);
      tasksWithTags.push(...tagMatches);
    }
    // Deduplicate by id
    const seen = new Set();
    tasks = tasksWithTags.filter(t => {
      if (seen.has(t.id)) return false;
      seen.add(t.id);
      return true;
    });
  } else {
    // No selective index applicable, get all tasks
    tasks = await getAllTasks();
  }

  // Apply post-fetch filters

  // Filter by collectionId (if not used as primary index)
  if (collectionId !== undefined && (statusArray || priorityArray || tags)) {
    tasks = tasks.filter(t => t.collectionId === collectionId);
  }

  // Filter by status (if not used as primary index or multiple statuses)
  if (statusArray && statusArray.length > 0) {
    if (collectionId !== undefined || statusArray.length > 1 || priorityArray || tags) {
      tasks = tasks.filter(t => statusArray.includes(t.status));
    }
  }

  // Filter by priority (if not used as primary index or multiple priorities)
  if (priorityArray && priorityArray.length > 0) {
    if (collectionId !== undefined || statusArray || priorityArray.length > 1 || tags) {
      tasks = tasks.filter(t => priorityArray.includes(t.priority));
    }
  }

  // Filter by tags (if not used as primary index)
  if (tags && tags.length > 0 && (collectionId !== undefined || statusArray || priorityArray)) {
    tasks = tasks.filter(t =>
      t.tags && t.tags.some(tag => tags.includes(tag))
    );
  }

  // Due date range filters
  if (dueBefore !== null) {
    tasks = tasks.filter(t => t.dueDate && t.dueDate <= dueBefore);
  }

  if (dueAfter !== null) {
    tasks = tasks.filter(t => t.dueDate && t.dueDate >= dueAfter);
  }

  // Search filter (summary/notes text match)
  if (search) {
    const searchLower = search.toLowerCase();
    tasks = tasks.filter(t => {
      const summaryMatch = t.summary && t.summary.toLowerCase().includes(searchLower);
      const notesMatch = t.notes && t.notes.toLowerCase().includes(searchLower);
      return summaryMatch || notesMatch;
    });
  }

  // Tasks that the user has not moved yet follow in the order of their due dates
  return sortTasks(sortBy === 'position' ? sortTasks(tasks, 'dueDate') : tasks, sortBy, sortOrder);
}

/** Order of the priorities, from least to most important */
const PRIORITY_WEIGHT = { low: 1, medium: 2, high: 3, critical: 4 };

/**
 * Sorts tasks. Tasks without a value (no due date, no collection, never moved) come last in both directions
 *
 * @param {Task[]} tasks - Tasks to sort. Stays as it is
 * @param {string} sortBy - 'dueDate', 'priority', 'createdAt', 'alpha', 'collection' or 'position'
 *   (the order that the user has set by dragging)
 * @param {string} [sortOrder='asc'] - 'asc' or 'desc'. For priorities, 'desc' has critical first
 * @param {Object} [options]
 * @param {Map<string, string>} [options.collectionNames] - Names by collection ID, for sortBy 'collection'
 * @returns {Task[]} Sorted tasks
 */
export function sortTasks(tasks, sortBy, sortOrder = 'asc', { collectionNames = new Map() } = {}) {
  const getValue = {
    priority: task => PRIORITY_WEIGHT[task.priority],
    createdAt: task => task.createdAt,
    alpha: task => task.summary,
    collection: task => collectionNames.get(task.collectionId),
    position: task => task.position
  }[sortBy] || (task => task.dueDate);

  const direction = sortOrder === 'desc' ? -1 : 1;
  const compare = (a, b) => (typeof a === 'string' ? a.localeCompare(b) : a - b);

  // Pairs, so that each value is looked up once
  return tasks
    .map(task => ({ task, value: getValue(task) ?? null }))
    .sort((a, b) => {
      if (a.value === null || b.value === null) return (a.value === null) - (b.value === null);
      return direction * compare(a.value, b.value);
    })
    .map(({ task }) => task);
}

/**
 * Get tasks for a specific collection
 *
 * @param {string} collectionId - Collection ID
 * @param {Object} [options] - Additional filter options
 * @returns {Promise<Task[]>} Tasks in collection
 *
 * @example
 * const tasks = await getTasksByCollection('col_123', { status: 'open' });
 */
export async function getTasksByCollection(collectionId, options = {}) {
  return selectTasks({ ...options, collectionId });
}

/**
 * Get uncategorized tasks (no collection)
 *
 * @param {Object} [options] - Additional filter options
 * @returns {Promise<Task[]>} Uncategorized tasks
 *
 * @example
 * const uncategorized = await getUncategorizedTasks();
 */
export async function getUncategorizedTasks(options = {}) {
  return selectTasks({ ...options, collectionId: null });
}

/**
 * Get tasks by status
 *
 * @param {string|string[]} status - Status or array of statuses
 * @param {Object} [options] - Additional filter options
 * @returns {Promise<Task[]>} Tasks with matching status
 *
 * @example
 * const openTasks = await getTasksByStatus('open');
 * const activeTasks = await getTasksByStatus(['open', 'active']);
 */
export async function getTasksByStatus(status, options = {}) {
  return selectTasks({ ...options, status });
}

/**
 * Get overdue tasks (the day they were due is over)
 *
 * @param {Object} [options] - Additional filter options
 * @returns {Promise<Task[]>} Overdue tasks
 *
 * @example
 * const overdue = await getOverdueTasks({ status: ['open', 'active'] });
 */
export async function getOverdueTasks(options = {}) {
  const tasks = await selectTasks({
    ...options,
    dueBefore: Date.now(),
    sortBy: 'dueDate',
    sortOrder: 'asc'
  });
  return tasks.filter(task => isOverdue(task.dueDate));
}

/**
 * Get high priority tasks
 *
 * @param {Object} [options] - Additional filter options
 * @returns {Promise<Task[]>} High and critical priority tasks
 *
 * @example
 * const urgent = await getHighPriorityTasks();
 */
export async function getHighPriorityTasks(options = {}) {
  return selectTasks({
    ...options,
    priority: ['high', 'critical'],
    sortBy: 'priority',
    sortOrder: 'desc'
  });
}

/**
 * Get completed tasks (fixed or abandoned)
 *
 * @param {Object} [options] - Additional filter options
 * @returns {Promise<Task[]>} Completed tasks
 *
 * @example
 * const completed = await getCompletedTasks({ sortBy: 'createdAt' });
 */
export async function getCompletedTasks(options = {}) {
  return selectTasks({
    ...options,
    status: ['fixed', 'abandoned'],
    sortBy: 'createdAt',
    sortOrder: 'desc'
  });
}

/**
 * Search tasks by summary or notes
 *
 * @param {string} query - Search query
 * @param {Object} [options] - Additional filter options
 * @returns {Promise<Task[]>} Matching tasks
 *
 * @example
 * const results = await searchTasks('authentication');
 */
export async function searchTasks(query, options = {}) {
  return selectTasks({ ...options, search: query });
}

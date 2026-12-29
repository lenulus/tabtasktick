/**
 * @file Which copies of a page to close, and which one to keep
 *
 * Pure functions, so that counting, previewing and closing always agree.
 *
 * @module services/selection/selectDuplicates
 */

import { getLastUse } from '../utils/lastUse.js';

const byCreation = (a, b) => (a.createdAt && b.createdAt && a.createdAt - b.createdAt) || a.id - b.id;
// Of two tabs that are both in use, in two windows, the user has switched to one of them later
const getUseTime = tab => (tab.active ? tab.lastAccessed : getLastUse(tab)) || tab.createdAt || 0;
const byLastUse = (a, b) => Number(Boolean(a.active)) - Number(Boolean(b.active)) || getUseTime(a) - getUseTime(b) || a.id - b.id;
const isFirst = condition => (a, b) => Number(condition(b)) - Number(condition(a));

/** The copy to keep comes first */
const KEEP_ORDERS = {
  oldest: () => byCreation,
  newest: () => (a, b) => byCreation(b, a),
  lru: () => byLastUse,
  mru: () => (a, b) => byLastUse(b, a),
  preferred: focusedWindowId => (a, b) => isFirst(tab => Boolean(tab.pinned))(a, b) ||
    isFirst(tab => Boolean(tab.active) && tab.windowId === focusedWindowId)(a, b) ||
    isFirst(tab => Boolean(tab.active))(a, b) ||
    byCreation(a, b)
};

/**
 * Selects the copies to close, so that one of each page stays open.
 *
 * @param {Object[]} tabs - Tabs with a dupeKey (see getDuplicateKey). Those without one are no copies
 * @param {Object} [options]
 * @param {string} [options.keep='oldest'] - The copy that stays: 'oldest', 'newest', 'mru' (most
 *   recently used), 'lru' (least recently used), 'preferred' (a pinned one, or else the one that the
 *   user is looking at, or else the oldest), 'all' (closes nothing) or 'none' (closes every copy)
 * @param {number|null} [options.focusedWindowId] - Window that the user is looking at, for 'preferred'
 * @param {boolean} [options.protectPinned=false] - Never close pinned copies. No other has to stay then
 * @returns {Object[]} The tabs to close
 */
export function selectCopiesToClose(tabs, { keep = 'oldest', focusedWindowId = null, protectPinned = false } = {}) {
  if (keep !== 'none' && !Object.hasOwn(KEEP_ORDERS, keep)) return []; // 'all'
  const isProtected = tab => protectPinned && Boolean(tab.pinned);

  return groupCopies(tabs).flatMap(copies => {
    const isKept = keep !== 'none' && !copies.some(isProtected);
    const kept = isKept ? pickCopyToKeep(copies, { keep, focusedWindowId }) : null;
    return copies.filter(tab => tab !== kept && !isProtected(tab));
  });
}

/**
 * Picks the copy that stays open.
 *
 * @param {Object[]} copies - Tabs that show the same page, at least one
 * @param {Object} options - keep and focusedWindowId, as for selectCopiesToClose
 * @returns {Object} One of the tabs
 */
export function pickCopyToKeep(copies, { keep, focusedWindowId = null }) {
  return [...copies].sort(KEEP_ORDERS[keep](focusedWindowId))[0];
}

/**
 * Groups tabs that show the same page.
 *
 * @param {Object[]} tabs - Tabs with a dupeKey
 * @returns {Object[][]} One list for each page that is open more than once
 */
export function groupCopies(tabs) {
  const pages = new Map();
  for (const tab of tabs) {
    if (!tab.dupeKey) continue; // Still loading: not a copy of anything yet
    if (!pages.has(tab.dupeKey)) pages.set(tab.dupeKey, []);
    pages.get(tab.dupeKey).push(tab);
  }
  return [...pages.values()].filter(copies => copies.length > 1);
}

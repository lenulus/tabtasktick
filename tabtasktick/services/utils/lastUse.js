/**
 * @file lastUse - When a tab was last in use
 *
 * @module services/utils/lastUse
 *
 * @architecture
 * - Layer: Utility (pure functions)
 * - Dependencies: None
 * - Used By: selectTabs, selectDuplicates, ExportImportService, dashboard
 */

/**
 * Returns when a tab was last in use.
 *
 * Do not use `tab.lastAccessed` for this. Chrome sets it when the user switches to a tab, and not
 * when they leave it: a page that was read for three hours until a moment ago would count as
 * unused for three hours, and a rule could close it.
 *
 * A tab is in use as long as it is the active one of its window, also if another window is in front.
 *
 * @param {Object} tab - Chrome tab, from TabTimeService.addTabTimes(). Without it, Chrome's time counts
 * @returns {number|null} Timestamp, or null if it is not known
 */
export function getLastUse(tab) {
  if (tab.active) return Date.now();
  return Math.max(tab.leftAt ?? 0, tab.lastAccessed ?? 0) || null;
}

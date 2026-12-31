/**
 * @file What "Quick Organize" on the dashboard finds to do
 *
 * @module services/selection/selectQuickOrganize
 */

import { getTabStatistics, selectTabs } from './selectTabs.js';
import { groupTabs } from '../execution/groupTabs.js';
import { getSavableUrl } from '../utils/collectionWindow.js';

/** Tabs that have not been looked at for this long count as inactive */
const INACTIVE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Finds what there is to organize in all windows, without changing anything
 *
 * Active and pinned tabs and tabs that play audio are never inactive or unused.
 *
 * @param {Object} [options]
 * @param {boolean} [options.protectPinned=false] - Whether "Close Duplicates" leaves pinned tabs open
 * @param {boolean} [options.protectGroups=false] - Whether "Group by Domain" leaves tabs in the groups that they are in
 * @returns {Promise<{duplicates: number, domainGroups: number, inactiveTabIds: number[], unusedTabs: number}>}
 *   Tabs that are copies, groups that grouping by domain would create or extend, tabs that have not
 *   been looked at for a week, and tabs that could be suspended
 */
export async function getQuickOrganizePreview({ protectPinned = false, protectGroups = false } = {}) {
  const notInUse = { active: false, pinned: false, audible: false };
  const [{ duplicates }, tabsToGroup, notRecentTabs, unusedTabs] = await Promise.all([
    getTabStatistics({ protectPinned }),
    selectTabs(protectGroups ? { grouped: false } : {}),
    selectTabs({ ...notInUse, minAge: INACTIVE_AFTER_MS }),
    selectTabs({ ...notInUse, discarded: false })
  ]);

  const { plan } = await groupTabs(tabsToGroup.map(tab => tab.id), { byDomain: true, scope: 'per_window', dryRun: true });

  return {
    duplicates,
    domainGroups: plan.length,
    // Not tabs whose last visit is unknown, or that could not be opened again
    inactiveTabIds: notRecentTabs.filter(tab => tab.lastAccessed && getSavableUrl(tab)).map(tab => tab.id),
    unusedTabs: unusedTabs.length
  };
}

/**
 * @file closingTabs - Closes tabs, and knows which ones are still being closed
 *
 * @description
 * Closing a tab takes as long as the user needs to answer if the page asks "Leave site?". Until then
 * the tab is still in the list of tabs, but whoever looks for copies of a page must not count on it:
 * if the user leaves the page and its last other copy was closed meanwhile, there is none left.
 *
 * If the user stays on the page, Chrome never says so. The tab then counts as being closed until it
 * shows another page, or until the service worker stops.
 *
 * @module services/utils/closingTabs
 *
 * @architecture
 * - Layer: Utility Service
 * - Dependencies: chrome.tabs
 * - Used By: TabActionsService, closeDuplicatesCore, SnoozeService (close tabs),
 *   DeduplicationOrchestrator, background-integrated.js (leave them out)
 */

/** ID of each tab -> address that it had when it was seen being closed, or null */
const closing = new Map();

/**
 * Closes tabs. Use this in place of chrome.tabs.remove.
 *
 * @param {number|number[]} tabIds - Tab IDs
 * @param {object} [chromeApi=chrome] - Chrome API
 * @returns {Promise<void>} Resolves when they are closed: never, if the user stays on a page
 */
export async function removeTabs(tabIds, chromeApi = chrome) {
  const ids = [tabIds].flat();
  ids.forEach(id => closing.set(id, null));
  try {
    await chromeApi.tabs.remove(tabIds);
  } finally {
    ids.forEach(id => closing.delete(id));
  }
}

/**
 * Whether a tab is about to be closed, and only waits for the answer of the user.
 *
 * @param {{id: number, url: string}} tab - Tab
 * @returns {boolean}
 */
export function isBeingClosed(tab) {
  if (!closing.has(tab.id)) return false;
  if (closing.get(tab.id) === null) closing.set(tab.id, tab.url);
  return closing.get(tab.id) === tab.url;
}

/**
 * @file selectMissingTabs - Which tabs of a backup are not open any more, and in which windows they belong
 *
 * Pure functions: they get the windows of the backup and those that are open.
 *
 * A window is recognized
 * 1. by its ID, if one of its tabs or pages is still in it. Chrome gives all windows new IDs when it
 *    is started, and a backup can come from another computer
 * 2. by the name that the user has given to it
 * 3. by its pages. A page that is open in several windows, such as the mail, says little about which
 *    one this is. When in doubt, it is another window: its tabs are easier to find in a window of
 *    their own than among those of a wrong one
 *
 * A tab is missing if its page is open nowhere. One that was moved to another window is not missing,
 * and neither is one that is snoozed.
 *
 * @module services/selection/selectMissingTabs
 */

import { normalizeUrlForDuplicates } from './selectTabs.js';
import { isSystemTab } from '../utils/windowCreation.js';

const getPage = url => (url && !isSystemTab(url) ? normalizeUrlForDuplicates(url) : '');

function getWebsite(url) {
  try {
    const { protocol, host } = new URL(url);
    return protocol.startsWith('http') ? host : null;
  } catch {
    return null;
  }
}

/** Adds what tabs are compared by. Those of the browser itself, such as its settings, are left out */
const describeTabs = tabs => tabs
  .map(tab => ({ tab, page: getPage(tab.url), website: getWebsite(tab.url), match: null }))
  .filter(({ page }) => page);

/** `counterpart` is the open window for one of the backup, and the other way round */
function describeWindow({ id, type = 'normal', name, tabs }) {
  const described = describeTabs(tabs);
  return { id, type, name, tabs: described, pages: new Set(described.map(({ page }) => page)), counterpart: null };
}

/**
 * @param {Object} options
 * @param {Object[]} options.savedWindows - Windows of the backup: `{ id, name, tabs: [{ id, url, pinned }] }`,
 *   with the tabs in their order. `name` is only set if the user has given one
 * @param {Object[]} options.openWindows - The open windows, in the same form, with their `type`
 * @param {Object[]} [options.snoozedTabs=[]] - Tabs that are snoozed now: `{ url }`
 * @returns {Object[]} For each window of the backup `{ id, openWindowId, tabs: [{ tab, openTabId, isSnoozed }] }`.
 *   A tab is missing if it has no `openTabId` and is not snoozed. `openWindowId` is null if the window
 *   is not open. Tabs that Chrome does not let us open are left out
 */
export function selectMissingTabs({ savedWindows, openWindows, snoozedTabs = [] }) {
  const saved = savedWindows.map(describeWindow);
  const open = openWindows.map(describeWindow);
  matchWindows(saved, open.filter(({ type }) => type === 'normal')); // Others cannot hold more tabs

  const everySaved = saved.flatMap(({ tabs }) => tabs);
  const everyOpen = open.flatMap(({ tabs }) => tabs);
  const isSamePage = (a, b) => a.page === b.page;
  // Web apps such as the mail change their address all the time
  const isSameApp = (a, b) => a.tab.pinned && b.tab.pinned && a.website !== null && a.website === b.website;
  const isSameTab = (a, b) => a.tab.id === b.tab.id && a.website === b.website;
  const matchInWindows = isSame => saved.filter(({ counterpart }) => counterpart)
    .forEach(({ tabs, counterpart }) => matchTabs(tabs, counterpart.tabs, isSame));

  matchTabs(everySaved, everyOpen, (a, b) => isSameTab(a, b) && isSamePage(a, b));
  matchInWindows(isSamePage);
  matchTabs(everySaved, everyOpen, isSameTab); // Shows another page of its website now
  matchInWindows(isSameApp);
  matchTabs(everySaved, everyOpen, isSamePage); // Was moved
  const snoozed = describeTabs(snoozedTabs.map(tab => ({ ...tab, isSnoozed: true })));
  matchTabs(everySaved, snoozed, isSamePage);

  return saved.map(({ id, counterpart, tabs }) => ({
    id,
    openWindowId: counterpart?.id ?? null,
    tabs: tabs.map(({ tab, match }) => {
      const isSnoozed = match?.tab.isSnoozed ?? false;
      return { tab, openTabId: match && !isSnoozed ? match.tab.id : null, isSnoozed };
    })
  }));
}

/** Finds the counterpart of each tab that has none yet. Every tab is the counterpart of one at most */
function matchTabs(savedTabs, otherTabs, isSame) {
  for (const savedTab of savedTabs.filter(({ match }) => !match)) {
    const other = otherTabs.find(otherTab => !otherTab.match && isSame(savedTab, otherTab));
    if (!other) continue;
    savedTab.match = other;
    other.match = savedTab;
  }
}

/** Finds the open window for each window of the backup. No open window is used twice */
function matchWindows(saved, open) {
  const getFree = windows => windows.filter(({ counterpart }) => !counterpart);
  const connect = (savedWindow, openWindow) => {
    if (savedWindow.counterpart || openWindow.counterpart) return;
    savedWindow.counterpart = openWindow;
    openWindow.counterpart = savedWindow;
  };

  for (const savedWindow of saved) {
    const openWindow = open.find(({ id }) => id === savedWindow.id);
    if (!openWindow) continue;
    const openTabIds = new Set(openWindow.tabs.map(({ tab }) => tab.id));
    const hasSameTab = savedWindow.tabs.some(({ tab }) => openTabIds.has(tab.id));
    if (hasSameTab || countCommonPages(savedWindow, openWindow) > 0) connect(savedWindow, openWindow);
  }

  for (const savedWindow of getFree(saved)) {
    const hasSameName = ({ name }) => name && name === savedWindow.name;
    const sameName = open.filter(hasSameName);
    if (sameName.length === 1 && saved.filter(hasSameName).length === 1) connect(savedWindow, sameName[0]);
  }

  // First by pages that are in one window only, then by what is left
  const isInOneWindow = page => [saved, open].every(windows => windows.filter(({ pages }) => pages.has(page)).length === 1);
  connectByPages({ minPages: 2, minShare: 1 / 4, isRelevant: isInOneWindow });
  connectByPages({ minPages: 1, minShare: 1 / 2 });

  function connectByPages({ minPages, minShare, isRelevant }) {
    const pairs = getFree(saved).flatMap(savedWindow => getFree(open).map(openWindow => {
      const count = countCommonPages(savedWindow, openWindow, isRelevant);
      return { savedWindow, openWindow, count, share: count / Math.min(savedWindow.pages.size, openWindow.pages.size) };
    }));
    pairs.filter(({ count, share }) => count >= minPages && share >= minShare)
      .sort((a, b) => b.count - a.count || b.share - a.share)
      .forEach(({ savedWindow, openWindow }) => connect(savedWindow, openWindow));
  }
}

const countCommonPages = (a, b, isRelevant = () => true) => (
  [...a.pages].filter(page => b.pages.has(page) && isRelevant(page)).length
);

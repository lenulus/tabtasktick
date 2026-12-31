/**
 * ClosedTabsService - Remembers the tabs that the extension has closed, and opens them again
 *
 * Whoever closes tabs calls expectClosing() first, with the reason. The tab is noted when Chrome says
 * that it is gone, and not before: if a page asks "Leave site?", the user may stay on it.
 *
 * Not remembered are private tabs (their addresses must not be stored), empty tabs, tabs that are
 * snoozed, and windows that are put away with their collection: those can be opened from there.
 *
 * Rules that run on their own leave a tab alone that was opened again, until Chrome is restarted.
 * Otherwise the rule that has closed it would do so again at once.
 *
 * ARCHITECTURE:
 * - Layer: Execution Service
 * - Dependencies: chrome.tabs, chrome.tabGroups, chrome.storage.session,
 *   storage-queries, TabTimeService, windowCreation
 * - Used By: TabActionsService, closeDuplicatesCore, WindowService (before they close something),
 *   ClearDataService, background (messages, rules)
 */

import { addTabTimes } from './TabTimeService.js';
import { getLastUse } from '../utils/lastUse.js';
import { safeAsyncListener } from '../utils/listeners.js';
import { createSerialQueue } from '../utils/serialQueue.js';
import { createBrowserWindow, findOpenWindow } from '../utils/windowCreation.js';
import {
  changeClosedTabs,
  deleteAllClosedTabs,
  deleteClosedTabs,
  getAllClosedTabs,
  pruneClosedTabs,
  saveClosedTabs
} from '../utils/storage-queries.js';

/** How long closed tabs are kept */
const KEEP_FOR_MS = 30 * 24 * 60 * 60 * 1000;

/** The oldest ones go first if a rule closes more than this in that time */
const MAX_CLOSED_TABS = 10000;

/** How long the user may take to answer "Leave site?". A tab that is still open then was not closed by us */
const MAX_WAIT_MS = 5 * 60 * 1000;

/** In chrome.storage.session: IDs of the open tabs that were opened again */
const REOPENED_KEY = 'reopenedTabs';

const EMPTY_PAGES = /^(about:blank|(chrome|edge):\/\/(newtab|new-tab-page)\/?)?$/;

const closing = new Map(); // Tab ID -> what will be stored about it, once it is closed
let closed = []; // Closed, and about to be stored

const inTurn = createSerialQueue(); // For everything that reads or changes the list
const reopenedInTurn = createSerialQueue();

/**
 * Starts listening. Call this on every start of the service worker, before anything asynchronous.
 *
 * @returns {Promise<void>} Resolves when tabs that were closed too long ago are deleted
 */
export async function initialize() {
  chrome.tabs.onRemoved.addListener(safeAsyncListener(async tabId => {
    const entry = closing.get(tabId);
    closing.delete(tabId);
    await Promise.all([
      entry && entry.expectedUntil > Date.now() && store(entry.closedTab),
      changeReopened(ids => ids.filter(id => id !== tabId))
    ]);
  }));

  // A tab gets a new ID when it is suspended
  chrome.tabs.onReplaced.addListener(safeAsyncListener((addedTabId, removedTabId) => (
    changeReopened(ids => ids.map(id => (id === removedTabId ? addedTabId : id)))
  )));

  await inTurn(() => pruneClosedTabs({ before: Date.now() - KEEP_FOR_MS, maxCount: MAX_CLOSED_TABS }));
}

/**
 * Notes where tabs are, because they are about to be closed. Never throws: tabs can be closed
 * without this.
 *
 * @param {number[]} tabIds - Tabs that will be closed now
 * @param {Object} [closedBy] - Why. Without it, they are not remembered
 * @param {'rule'|'duplicates'|'user'|'import'|'report'} closedBy.type - What closes them
 * @param {number} closedBy.time - When this began. The same for everything that is closed together
 * @param {string} [closedBy.ruleId]
 * @param {string} [closedBy.ruleName] - Without an ID it is a rule that ran once and is not stored
 * @returns {Promise<void>}
 */
export async function expectClosing(tabIds, closedBy) {
  if (!closedBy || tabIds.length === 0) return;

  try {
    const [openTabs, groups] = await Promise.all([
      chrome.tabs.query({}).then(addTabTimes),
      chrome.tabGroups.query({})
    ]);
    const ids = new Set(tabIds);
    const windowsThatStay = new Set(openTabs.filter(tab => !ids.has(tab.id)).map(tab => tab.windowId));
    const { type, time, ruleId, ruleName } = closedBy;

    for (const tab of openTabs) {
      const url = tab.url || tab.pendingUrl || '';
      if (!ids.has(tab.id) || tab.incognito || EMPTY_PAGES.test(url)) continue;

      const group = groups.find(({ id }) => id === tab.groupId);
      closing.set(tab.id, {
        expectedUntil: Date.now() + MAX_WAIT_MS,
        closedTab: {
          id: `${time}-${crypto.randomUUID()}`,
          url,
          title: tab.title || url,
          pinned: tab.pinned,
          lastUsed: getLastUse(tab),
          windowId: tab.windowId,
          index: tab.index,
          isWholeWindow: !windowsThatStay.has(tab.windowId), // Then it comes back in a window of its own
          group: group ? { id: group.id, title: group.title ?? '', color: group.color, collapsed: group.collapsed } : null,
          closedAt: time,
          closedBy: { type, ...(ruleId && { ruleId }), ...(ruleName && { ruleName }) }
        }
      });
    }
  } catch (error) {
    console.error('Tabs are closed without being remembered:', error);
  }
}

/**
 * Takes back expectClosing() for a tab that could not be closed.
 *
 * @param {number} tabId
 */
export function cancelClosing(tabId) {
  closing.delete(tabId);
}

/**
 * Lists the tabs that were closed in the last 30 days.
 *
 * @param {Object} [options]
 * @param {number} [options.since] - Only those that were closed at this time or later
 * @returns {Promise<Object[]>} The latest first; tabs that were closed together in the order in which they were open
 */
export async function getClosedTabs({ since = 0 } = {}) {
  const closedTabs = await inTurn(() => getAllClosedTabs({ since }));
  return closedTabs
    .filter(({ closedAt }) => closedAt > Date.now() - KEEP_FOR_MS)
    .sort((a, b) => b.closedAt - a.closedAt || byPosition(a, b));
}

/**
 * Opens closed tabs again, in the window and the tab group in which they were.
 *
 * The window with the focus keeps it. A window that is gone is opened again only if all of its tabs
 * were closed together. Otherwise its tabs are opened in the last window that the user has used.
 *
 * @param {string[]} ids - From getClosedTabs. Those that are open again already are ignored
 * @returns {Promise<{reopened: {id: string, tabId: number}[], failed: {id: string, error: string}[]}>}
 */
export async function reopenTabs(ids) {
  return inTurn(async () => {
    const wanted = new Set(ids);
    let closedTabs = (await getAllClosedTabs()).filter(({ id }) => wanted.has(id)).sort(byPosition);
    const reopened = [];
    const failed = [];

    while (closedTabs.length > 0) {
      const [closedTab] = closedTabs;
      closedTabs = closedTabs.slice(1);
      try {
        const { tabId, moved } = await reopenTab(closedTab);
        reopened.push({ id: closedTab.id, tabId });
        await deleteClosedTabs([closedTab.id]);
        if (moved) {
          // The next ones belong into the same window and group
          closedTabs = closedTabs.map(moved);
          await changeClosedTabs(moved);
        }
      } catch (error) {
        failed.push({ id: closedTab.id, error: error.message });
      }
    }
    return { reopened, failed };
  });
}

/** Deletes the list. */
export async function clearClosedTabs() {
  closing.clear();
  await inTurn(async () => {
    closed = [];
    await deleteAllClosedTabs();
  });
}

/**
 * After a restart of Chrome, all windows have new IDs. This tells where the old ones are.
 *
 * @param {Map<number, number>} windowIds - ID before the restart -> ID now
 * @returns {Promise<void>}
 */
export async function followWindows(windowIds) {
  await inTurn(() => changeClosedTabs(closedTab => (
    windowIds.has(closedTab.windowId) ? { ...closedTab, windowId: windowIds.get(closedTab.windowId) } : closedTab
  )));
}

/**
 * Leaves out the tabs that the user has opened again. For rules that close tabs and run on their own.
 *
 * @param {Object[]} tabs - Chrome tabs
 * @returns {Promise<Object[]>}
 */
export async function withoutReopenedTabs(tabs) {
  const reopenedIds = new Set(await reopenedInTurn(readReopened));
  return tabs.filter(tab => !reopenedIds.has(tab.id));
}

const byPosition = (a, b) => a.windowId - b.windowId || a.index - b.index;

/** Stores a closed tab. All that are closed while others are being stored are stored together */
function store(closedTab) {
  closed.push(closedTab);
  return inTurn(async () => {
    if (closed.length === 0) return;
    const closedTabs = closed;
    closed = [];
    await saveClosedTabs(closedTabs);
  });
}

/**
 * Opens one tab where it was.
 *
 * @returns {Promise<{tabId: number, moved: function(Object): Object|null}>} `moved` corrects what is
 *   known about other closed tabs, if a window or a group had to be created
 */
async function reopenTab(closedTab) {
  const { url, pinned, index, windowId: oldWindowId, isWholeWindow } = closedTab;
  const openGroups = closedTab.group ? await chrome.tabGroups.query({}) : [];
  const oldGroup = openGroups.find(({ id }) => id === closedTab.group.id);

  let tab;
  const windowId = await findOpenWindow(oldGroup?.windowId ?? oldWindowId, { orLastFocused: !isWholeWindow });
  if (windowId === null) {
    const { tabs } = await createBrowserWindow({ url, focused: false });
    [tab] = tabs;
    if (pinned) await chrome.tabs.update(tab.id, { pinned });
  } else {
    tab = await chrome.tabs.create({ windowId, url, pinned, index, active: false });
  }
  await changeReopened(ids => [...ids, tab.id]);

  const group = pinned ? null : closedTab.group;
  const groupId = await putIntoGroup(tab.id, group, oldGroup ?? openGroups.find(({ windowId, title, color }) => (
    windowId === tab.windowId && title && title === group?.title && color === group.color
  )));

  const isNewWindow = windowId === null;
  const isOtherGroup = groupId !== null && groupId !== group.id;
  const moved = other => ({
    ...other,
    ...(isNewWindow && other.windowId === oldWindowId && { windowId: tab.windowId }),
    ...(isOtherGroup && other.group?.id === group.id && { group: { ...other.group, id: groupId } })
  });
  return { tabId: tab.id, moved: isNewWindow || isOtherGroup ? moved : null };
}

/**
 * Puts a tab into its group, or takes it out of one: Chrome adds a tab to the group between whose
 * tabs it is opened. A tab that is not in its group is better than none, so this never throws.
 *
 * @param {number} tabId
 * @param {Object|null} group - As it is stored
 * @param {Object} [openGroup] - The group, if it is still open
 * @returns {Promise<number|null>} ID of the group
 */
async function putIntoGroup(tabId, group, openGroup) {
  try {
    if (!group) {
      const { groupId } = await chrome.tabs.get(tabId);
      if (groupId > -1) await chrome.tabs.ungroup(tabId);
      return null;
    }
    if (openGroup) return await chrome.tabs.group({ tabIds: [tabId], groupId: openGroup.id });

    const { windowId } = await chrome.tabs.get(tabId);
    const groupId = await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId } });
    const { title, color, collapsed } = group;
    await chrome.tabGroups.update(groupId, { title, color, collapsed });
    return groupId;
  } catch (error) {
    console.error('Could not put a tab into its group again:', error);
    return null;
  }
}

async function readReopened() {
  const { [REOPENED_KEY]: ids = [] } = await chrome.storage.session.get(REOPENED_KEY);
  return ids;
}

function changeReopened(change) {
  return reopenedInTurn(async () => {
    const ids = await readReopened();
    const changedIds = change(ids);
    if (changedIds.join() !== ids.join()) await chrome.storage.session.set({ [REOPENED_KEY]: changedIds });
  });
}

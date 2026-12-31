/**
 * @file UndoService - Takes back what was just done to many tabs at once
 *
 * @description
 * For a button "Undo" that is shown right after something was done: grouping tabs, or what a suggestion
 * of the health report did. Before it, the caller takes a snapshot of all tabs. After it, the caller
 * says what has changed, and gets an ID for undo().
 *
 * - Closed tabs are opened again (ClosedTabsService), and snoozed ones are woken
 * - Tabs that were grouped leave their group and go back to their old place, and into their old group.
 *   A group that is gone is made again
 *
 * Whatever the user has changed since then stays: tabs that were closed, or that are no longer in the
 * group into which they were put, are left alone, and new tabs stay beside the tab that is before them.
 *
 * The snapshots are gone when Chrome is closed. Then the tabs have other IDs, and nobody remembers what
 * "Undo" would mean.
 *
 * @module services/execution/UndoService
 *
 * @architecture
 * - Layer: Execution Service
 * - Dependencies: ClosedTabsService, SnoozeService, serialQueue, chrome.tabs, chrome.tabGroups,
 *   chrome.storage.session
 * - Used By: background (health report, "Group by Domain")
 *
 * @example
 * const before = await takeSnapshot();
 * await groupTabs(tabIds, { byDomain: true });
 * const undoId = await remember(before, { groupedTabIds: tabIds });
 * // When the user clicks "Undo":
 * await undo(undoId);
 */

import { getClosedTabs, reopenTabs } from './ClosedTabsService.js';
import * as SnoozeService from './SnoozeService.js';
import { safeAsyncListener } from '../utils/listeners.js';
import { createSerialQueue } from '../utils/serialQueue.js';

/** In chrome.storage.session, because the service worker stops while the user reads what was done */
const STORAGE_KEY = 'undo';

/** The oldest ones are forgotten */
const MAX_ENTRIES = 20;

const inTurn = createSerialQueue();

/** Starts listening. Call this on every start of the service worker, before anything asynchronous. */
export function initialize() {
  // A tab gets a new ID when it is suspended
  chrome.tabs.onReplaced.addListener(safeAsyncListener((addedTabId, removedTabId) => inTurn(async () => {
    const entries = await readEntries();
    const follow = tab => (tab.id === removedTabId ? { ...tab, id: addedTabId } : tab);
    if (entries.length === 0) return;
    await writeEntries(entries.map(entry => ({ ...entry, tabs: entry.tabs.map(follow), grouped: entry.grouped.map(follow) })));
  })));
}

/**
 * Notes where all tabs are, and which groups there are.
 *
 * @returns {Promise<{tabs: Object[], groups: Object[]}>} For remember()
 */
export async function takeSnapshot() {
  const [tabs, groups] = await Promise.all([chrome.tabs.query({}), chrome.tabGroups.query({})]);
  return {
    tabs: tabs.map(({ id, windowId, groupId }) => ({ id, windowId, groupId })), // By window, in their order
    groups: groups.map(({ id, title, color, collapsed }) => ({ id, title, color, collapsed }))
  };
}

/**
 * Stores what is needed to take something back.
 *
 * @param {{tabs: Object[], groups: Object[]}} before - From takeSnapshot(), before anything was done
 * @param {Object} changes - What was done
 * @param {number[]} [changes.groupedTabIds] - Tabs that were put into groups
 * @param {Object[]} [changes.snoozedTabs] - Entries of the list of snoozed tabs
 * @param {number} [changes.closedAt] - `closedBy.time` of the tabs that were closed
 * @param {Object} [changes.data] - Anything else that the caller needs. undo() returns it
 * @returns {Promise<string>} ID for undo()
 */
export async function remember(before, { groupedTabIds = [], snoozedTabs = [], closedAt = null, data = null }) {
  const oldGroupIds = new Map(before.tabs.map(tab => [tab.id, tab.groupId]));
  const hasChanged = tab => groupedTabIds.includes(tab.id) && tab.groupId !== oldGroupIds.get(tab.id); // It may have been in the group before
  const entry = {
    ...before,
    id: crypto.randomUUID(),
    grouped: (await chrome.tabs.query({})).filter(hasChanged).map(({ id, groupId }) => ({ id, groupId })),
    snoozed: snoozedTabs.map(({ id, originalTabId }) => ({ id, originalTabId })),
    closedAt,
    data
  };
  await inTurn(async () => writeEntries([...await readEntries(), entry].slice(-MAX_ENTRIES)));
  return entry.id;
}

/**
 * Looks at what was stored with remember().
 *
 * @param {string} id
 * @returns {Promise<Object|null>} Its `data`, or null if it was taken back already, or is forgotten
 */
export async function getUndoData(id) {
  const entry = (await inTurn(readEntries)).find(entry => entry.id === id);
  return entry ? entry.data ?? {} : null;
}

/**
 * Takes back what was done. This works once.
 *
 * @param {string} id - From remember()
 * @returns {Promise<{reopened: number, woken: number, ungrouped: number, failed: number}>} How many
 *   tabs were opened, woken and taken out of groups, and how many could not be opened
 * @throws {Error} If it was taken back already, or is forgotten
 */
export async function undo(id) {
  const entry = await inTurn(async () => {
    const entries = await readEntries();
    await writeEntries(entries.filter(entry => entry.id !== id));
    return entries.find(entry => entry.id === id);
  });
  if (!entry) throw new Error('This can no longer be undone');

  const closedTabs = entry.closedAt ? (await getClosedTabs({ since: entry.closedAt })).filter(({ closedAt }) => closedAt === entry.closedAt) : [];
  const { reopened, failed } = await reopenTabs(closedTabs.map(tab => tab.id));

  const ungrouped = await ungroup(entry.grouped);
  const { woken, failed: stillSnoozed } = entry.snoozed.length > 0
    ? await SnoozeService.wakeTabs(entry.snoozed.map(tab => tab.id), { makeActive: false })
    : { woken: [], failed: [] };
  const wokenTabs = woken.map(({ id, tabId }) => ({ id: tabId, oldId: entry.snoozed.find(tab => tab.id === id).originalTabId }));

  await putBack(entry, [...ungrouped.map(id => ({ id, oldId: id })), ...wokenTabs]);
  return { reopened: reopened.length, woken: woken.length, ungrouped: ungrouped.length, failed: failed.length + stillSnoozed.length };
}

/** Takes the tabs out of the groups into which they were put. Returns the IDs of those that are still there */
async function ungroup(grouped) {
  const groupIds = new Map(grouped.map(({ id, groupId }) => [id, groupId]));
  const tabs = grouped.length > 0 ? await chrome.tabs.query({}) : [];
  const ids = tabs.filter(tab => tab.groupId !== -1 && tab.groupId === groupIds.get(tab.id)).map(tab => tab.id);
  if (ids.length > 0) await chrome.tabs.ungroup(ids);
  return ids;
}

/**
 * Moves tabs to where they were, and into the groups in which they were. If their window is gone, they
 * stay where they are.
 *
 * @param {{tabs: Object[], groups: Object[]}} before - From takeSnapshot()
 * @param {{id: number, oldId: number}[]} returning - The tabs, with their ID now and then
 */
async function putBack(before, returning) {
  const newIds = new Map(returning.map(({ id, oldId }) => [oldId, id]));
  const openTabs = await chrome.tabs.query({});

  for (const [windowId, oldTabs] of groupBy(before.tabs, tab => tab.windowId)) {
    const tabs = oldTabs.filter(tab => newIds.has(tab.id)).map(tab => ({ ...tab, id: newIds.get(tab.id) }));
    const strip = openTabs.filter(tab => tab.windowId === windowId).map(tab => tab.id);
    if (tabs.length === 0 || strip.length === 0) continue;

    const ids = tabs.map(tab => tab.id);
    const target = getOldOrder(oldTabs.map(tab => newIds.get(tab.id) ?? tab.id), strip, new Set(ids));
    if (target.join() !== strip.join()) {
      // One after another from the left: whatever is left of a tab is in its place already
      for (const id of ids) await chrome.tabs.move(id, { windowId, index: -1 });
      for (const id of ids) await chrome.tabs.move(id, { windowId, index: target.indexOf(id) });
    }

    for (const [groupId, members] of groupBy(tabs, tab => tab.groupId)) {
      const memberIds = members.map(tab => tab.id);
      if (groupId === -1) await leaveGroups(memberIds);
      else await putIntoGroup(memberIds, before.groups.find(group => group.id === groupId), windowId);
    }
  }
}

/**
 * The order of the tabs of a window after some of them have returned
 *
 * @param {number[]} oldOrder - All tabs that were open in the window then
 * @param {number[]} strip - The tabs that are open in it now, in their order
 * @param {Set<number>} returning - Which ones go back to their place. The others keep their order
 * @returns {number[]} Each returning tab is behind the tab that was before it, or, if that one is
 *   gone, behind the one before that
 */
function getOldOrder(oldOrder, strip, returning) {
  const order = strip.filter(id => !returning.has(id));
  oldOrder.forEach((id, index) => {
    if (!returning.has(id)) return;
    const neighbor = oldOrder.slice(0, index).findLast(other => order.includes(other));
    order.splice(order.indexOf(neighbor) + 1, 0, id); // At the beginning if there is none
  });
  return order;
}

/** Chrome adds a tab to the group between whose tabs it is moved */
async function leaveGroups(tabIds) {
  const tabs = await Promise.all(tabIds.map(id => chrome.tabs.get(id)));
  const grouped = tabs.filter(tab => tab.groupId !== -1).map(tab => tab.id);
  if (grouped.length > 0) await chrome.tabs.ungroup(grouped);
}

async function putIntoGroup(tabIds, { id, title, color, collapsed }, windowId) {
  const openGroups = await chrome.tabGroups.query({ windowId });
  if (openGroups.some(group => group.id === id)) {
    await chrome.tabs.group({ tabIds, groupId: id });
    return;
  }
  const groupId = await chrome.tabs.group({ tabIds, createProperties: { windowId } });
  await chrome.tabGroups.update(groupId, { title, color, collapsed });
}

function groupBy(items, getKey) {
  const groups = new Map();
  for (const item of items) groups.set(getKey(item), [...groups.get(getKey(item)) ?? [], item]);
  return groups;
}

async function readEntries() {
  const { [STORAGE_KEY]: entries = [] } = await chrome.storage.session.get(STORAGE_KEY);
  return entries;
}

function writeEntries(entries) {
  return chrome.storage.session.set({ [STORAGE_KEY]: entries });
}

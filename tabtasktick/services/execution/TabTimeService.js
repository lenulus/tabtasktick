/**
 * TabTimeService - Remembers when each open tab was opened
 *
 * Chrome only says when a tab was last used, not when it was opened. This service notes it, and
 * stores it, because the service worker stops whenever it has nothing to do.
 *
 * Tabs have new IDs after a restart of Chrome. Restored tabs are then recognized by their windows:
 * a window is back if more than half of its pages, and at least two, are open in one window again,
 * and one of them was last used before the restart. Chrome restores the time of the last use, and
 * a new tab cannot have such a time. Without this, the pages that Chrome is set to open at every
 * start would look like the ones of the last session.
 *
 * If it is not known when a tab was opened, it counts as opened when it was last used. A tab can
 * look younger than it is then, but never older: a rule may close old tabs.
 *
 * ARCHITECTURE:
 * - Layer: Execution Service
 * - Dependencies: chrome.tabs, chrome.storage
 * - Used By: background (rules, Test Mode), ExportImportService, ClearDataService
 */

import { safeAsyncListener } from '../utils/listeners.js';

/** Stored as [{ id, windowId, url, created }], in the order of the tabs */
const STORAGE_KEY = 'tabTimes';

/** When that was stored. The session of Chrome that it is about was still running then */
const SAVED_AT_KEY = 'tabTimesSavedAt';

/** Longer addresses are mostly pages inside a data: URL. They are not worth storing. */
const MAX_URL_LENGTH = 2000;

let saveDelay = null; // Set by initialize(): only the background stores anything
let saveTimer = null;
let loading = null; // Promise of a Map: tab ID -> timestamp

/**
 * Starts keeping track. Call this on every start of the service worker, before anything
 * asynchronous, so that no event is missed.
 *
 * @param {Object} [options]
 * @param {number} [options.saveDelayMs=2000] - How long changes are collected before they are stored
 * @returns {Promise<void>} Resolves when the stored times are loaded
 */
export async function initialize({ saveDelayMs = 2000 } = {}) {
  saveDelay = saveDelayMs;

  chrome.tabs.onCreated.addListener(safeAsyncListener(async tab => {
    const created = getEarliestKnownTime(tab); // Before waiting for anything
    const times = await load();
    if (!times.has(tab.id)) times.set(tab.id, created);
    scheduleSave();
  }));

  chrome.tabs.onRemoved.addListener(safeAsyncListener(async tabId => {
    const times = await load();
    times.delete(tabId);
    // Tabs that are opened from now on may be restored ones
    if (times.size === 0) loading = null;
    scheduleSave();
  }));

  // A tab gets a new ID when it is suspended
  chrome.tabs.onReplaced.addListener(safeAsyncListener(async (addedTabId, removedTabId) => {
    const times = await load();
    if (times.has(removedTabId)) times.set(addedTabId, times.get(removedTabId));
    times.delete(removedTabId);
    scheduleSave();
  }));

  // What is needed to recognize the tabs after a restart has changed
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.url) scheduleSave();
  });
  chrome.tabs.onAttached.addListener(() => scheduleSave());

  await load();
}

/**
 * When each open tab was opened.
 *
 * @returns {Promise<Map<number, number>>} Tab ID -> timestamp
 *
 * @example
 * const creationTimes = await getCreationTimes();
 * const age = Date.now() - creationTimes.get(tab.id);
 */
export async function getCreationTimes() {
  return new Map(await load());
}

/**
 * Pretends that a tab was opened at a certain time. For Test Mode.
 *
 * @param {number} tabId - Tab ID
 * @param {number} created - Timestamp
 */
export async function setCreationTime(tabId, created) {
  (await load()).set(tabId, created);
  scheduleSave();
}

/** Forgets everything that is in memory. Call this before deleting the stored data. */
export function reset() {
  clearTimeout(saveTimer);
  saveTimer = null;
  loading = null;
}

function load() {
  loading ??= readTimes().catch(error => {
    loading = null; // Let the next caller retry
    throw error;
  });
  return loading;
}

async function readTimes() {
  const [{ [STORAGE_KEY]: saved = [], [SAVED_AT_KEY]: savedAt = 0 }, tabs] = await Promise.all([
    chrome.storage.local.get([STORAGE_KEY, SAVED_AT_KEY]),
    chrome.tabs.query({})
  ]);

  const openIds = new Set(tabs.map(tab => tab.id));
  const isSameSession = saved.some(({ id }) => openIds.has(id));
  const times = isSameSession
    ? new Map(saved.map(({ id, created }) => [id, created]))
    : findRestoredTabs(saved, tabs, savedAt);

  const unknownTabs = tabs.filter(tab => !times.has(tab.id));
  unknownTabs.forEach(tab => times.set(tab.id, getEarliestKnownTime(tab)));

  if (tabs.length === 0) loading = null; // Chrome has no window yet: look again when it has
  else if (unknownTabs.length > 0 || !isSameSession) scheduleSave();
  return times;
}

const getEarliestKnownTime = tab => Math.min(tab.lastAccessed || Infinity, Date.now());

const getUrl = tab => tab.url || tab.pendingUrl; // A tab has no address of its own until its page answers

/**
 * Finds the tabs of an earlier session of Chrome that are open again.
 *
 * @param {Object[]} savedTabs - What was stored in that session
 * @param {Object[]} openTabs - The tabs that are open now
 * @param {number} savedAt - When `savedTabs` was stored
 * @returns {Map<number, number>} ID of the open tab -> when it was opened in the earlier session
 */
function findRestoredTabs(savedTabs, openTabs, savedAt) {
  const savedWindows = groupByWindow(savedTabs);
  const usedBefore = new Set(openTabs.filter(tab => tab.lastAccessed <= savedAt).map(tab => tab.id));
  const restored = groupByWindow(openTabs).flatMap(openWindow => {
    const candidates = savedWindows
      .map(savedWindow => ({ savedWindow, matches: matchTabs(savedWindow, openWindow) }))
      .filter(({ savedWindow, matches }) => matches.length >= 2 && matches.length > savedWindow.length / 2)
      .filter(({ matches }) => matches.some(([tabId]) => usedBefore.has(tabId)))
      .sort((a, b) => b.matches.length - a.matches.length);
    return candidates[0]?.matches ?? [];
  });
  return new Map(restored);
}

function groupByWindow(tabs) {
  const windows = new Map();
  for (const tab of tabs) {
    if (!windows.has(tab.windowId)) windows.set(tab.windowId, []);
    windows.get(tab.windowId).push(tab);
  }
  return [...windows.values()];
}

/** Pairs the tabs that show the same page, in their order: [ID of the open tab, created] */
function matchTabs(savedWindow, openWindow) {
  const left = [...savedWindow];
  return openWindow.flatMap(tab => {
    const index = left.findIndex(({ url }) => url && url === getUrl(tab));
    return index === -1 ? [] : [[tab.id, left.splice(index, 1)[0].created]];
  });
}

/** Stores the changes soon. Further changes do not put it off. */
function scheduleSave() {
  if (saveDelay === null) return;
  saveTimer ??= setTimeout(() => {
    saveTimer = null;
    save().catch(error => console.error('Failed to save when tabs were opened:', error));
  }, saveDelay);
}

async function save() {
  const tabs = await chrome.tabs.query({});
  // The last window was closed. Chrome may restore it later, so what is stored is still needed.
  if (tabs.length === 0) return;

  const times = await load();
  await chrome.storage.local.set({
    [SAVED_AT_KEY]: Date.now(),
    [STORAGE_KEY]: tabs.map(tab => ({
      id: tab.id,
      windowId: tab.windowId,
      url: isWorthStoring(tab) ? getUrl(tab) : undefined,
      created: times.get(tab.id) ?? getEarliestKnownTime(tab)
    }))
  });
}

/** The addresses of private windows are never written to the disk */
const isWorthStoring = tab => !tab.incognito && getUrl(tab)?.length <= MAX_URL_LENGTH;

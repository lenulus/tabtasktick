/**
 * TabTimeService - Remembers when each open tab was opened, when the user left it, since when it is
 * silent, and how long it has played sound
 *
 * Chrome only says when the user switched to a tab (`tab.lastAccessed`), and whether it plays sound
 * now. This service notes the rest, and stores it, because the service worker stops whenever it has
 * nothing to do.
 *
 * Tabs have new IDs after a restart of Chrome. Restored tabs are then recognized by their windows:
 * a window is back if more than half of its pages, and at least two, are open in one window again,
 * and one of them was last used before the restart. Chrome restores `lastAccessed`, and a new tab
 * cannot have such a time. Without this, the pages that Chrome is set to open at every
 * start would look like the ones of the last session.
 *
 * If it is not known when a tab was opened, it counts as opened when it was last used. A tab can
 * look younger than it is then, but never older: a rule may close old tabs. For the same reason, a
 * tab that was left at an unknown time counts as left when that is noticed, and one that may have
 * played sound earlier counts as silent since then.
 *
 * How long a tab has played tells videos, music and calls from other pages, whatever the website. Sounds
 * of notifications are too short to count, and it starts over when the tab goes to another website.
 *
 * ARCHITECTURE:
 * - Layer: Execution Service
 * - Dependencies: listeners, domainUtils, chrome.tabs, chrome.storage
 * - Used By: background (rules, Test Mode), selectTabs, DeduplicationOrchestrator,
 *   ExportImportService, ClearDataService, dashboard (All Tabs)
 */

import { extractDomain } from '../utils/domainUtils.js';
import { safeAsyncListener } from '../utils/listeners.js';

/** Stored as [{ id, windowId, url, created, active, leftAt, quietSince, playingSince, played }], in the order of the tabs */
const STORAGE_KEY = 'tabTimes';

/** When that was stored. The session of Chrome that it is about was still running then */
const SAVED_AT_KEY = 'tabTimesSavedAt';

/** A sound that is shorter is one of a notification */
const MIN_PLAYING_MS = 10 * 1000;

/**
 * People pause while they talk, so a call starts and ends playing sound every few seconds. Such changes
 * wait this many times longer until they are stored: 20 seconds. Chrome stops the service worker after 30
 */
const SOUND_SAVE_DELAYS = 9; // And then the usual delay

/** Longer addresses are mostly pages inside a data: URL. They are not worth storing. */
const MAX_URL_LENGTH = 2000;

let saveDelay = null; // Set by initialize(): only the background stores anything
let tellWindowsRestored = null;
let saveTimer = null;
let soundSaveTimer = null;
let loading = null; // Promise of a Map: tab ID -> { created, active, leftAt, quietSince, playingSince, played, site }
let resets = 0; // Counts the calls of reset()

/**
 * Starts keeping track. Call this on every start of the service worker, before anything
 * asynchronous, so that no event is missed.
 *
 * @param {Object} [options]
 * @param {number} [options.saveDelayMs=2000] - How long changes are collected before they are stored
 * @param {function(Map<number, number>): Promise} [options.onWindowsRestored] - Called after a restart of
 *   Chrome if windows are open again. Gets the ID of each before the restart -> its ID now
 * @returns {Promise<void>} Resolves when the stored times are loaded
 */
export async function initialize({ saveDelayMs = 2000, onWindowsRestored = null } = {}) {
  saveDelay = saveDelayMs;
  tellWindowsRestored = onWindowsRestored;

  chrome.tabs.onCreated.addListener(safeAsyncListener(async tab => {
    const created = getEarliestKnownTime(tab); // Before waiting for anything
    const times = await load();
    if (!times.has(tab.id)) times.set(tab.id, { created, quietSince: created, site: getSite(tab) });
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

  chrome.tabs.onUpdated.addListener(safeAsyncListener(async (tabId, { url, audible }) => {
    if (url === undefined && audible === undefined) return;
    const now = Date.now(); // Before waiting for anything
    if (url) scheduleSave(); // It is needed to recognize the tab after a restart

    const time = (await load()).get(tabId);
    if (!time) return;
    if (url) noteSite(time, getSite({ url }), now);
    if (audible !== undefined && noteSound(time, audible, now)) scheduleSoundSave();
  }));

  // The active tab of a window has changed, or an active tab was moved and is not in front any more
  const noteChange = async () => {
    const now = Date.now(); // Before waiting for anything
    const times = await load();
    if (noteLeftTabs(times, await chrome.tabs.query({ active: true }), now)) scheduleSave();
  };
  chrome.tabs.onActivated.addListener(safeAsyncListener(noteChange));
  chrome.tabs.onAttached.addListener(safeAsyncListener(async () => {
    scheduleSave(); // Its window is needed to recognize it after a restart
    await noteChange();
  }));

  await load();
}

/**
 * Adds to tabs what Chrome does not say about them.
 *
 * @param {Object[]} tabs - Chrome tabs
 * @returns {Promise<Object[]>} Copies of the tabs with `createdAt`, with `quietSince` (when a tab that
 *   is silent now has last played sound, or was opened), with `playedFor` (how long it has played on
 *   this website, in milliseconds), and with `leftAt` if the user has left them.
 *   See getLastUse() for when a tab was last in use
 *
 * @example
 * const tabs = await addTabTimes(await chrome.tabs.query({}));
 * const unusedFor = Date.now() - getLastUse(tabs[0]);
 */
export async function addTabTimes(tabs) {
  const times = await load();
  return tabs.map(tab => {
    const time = times.get(tab.id);
    const { created, active, leftAt, quietSince } = time ?? {};
    return {
      ...tab,
      createdAt: tab.createdAt || created,
      quietSince,
      playedFor: time && getPlayed(time, Date.now()),
      leftAt: active && !tab.active ? Date.now() : leftAt // Left just now: the event is still on its way
    };
  });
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
  return new Map([...await load()].map(([id, { created }]) => [id, created]));
}

/**
 * Pretends that a tab was opened at a certain time. For Test Mode.
 *
 * @param {number} tabId - Tab ID
 * @param {number} created - Timestamp
 */
export async function setCreationTime(tabId, created) {
  const times = await load();
  times.set(tabId, { ...times.get(tabId), created });
  scheduleSave();
}

/** Forgets everything that is in memory. Call this before and after deleting the stored data. */
export function reset() {
  resets++;
  clearTimeout(saveTimer);
  clearTimeout(soundSaveTimer);
  saveTimer = null;
  soundSaveTimer = null;
  loading = null;
}

function load() {
  // Pages of the extension do not follow the changes, so they always need what is stored now
  if (saveDelay === null) return readTimes();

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
  const restoredWindows = isSameSession ? [] : findRestoredWindows(saved, tabs, savedAt);
  const times = new Map(isSameSession
    ? saved.map(entry => [entry.id, { ...pickTimes(entry), site: getSite(entry) }])
    : restoredWindows.flatMap(({ tabs: restoredTabs }) => restoredTabs));
  if (restoredWindows.length > 0) {
    tellWindowsRestored?.(new Map(restoredWindows.map(({ oldId, newId }) => [oldId, newId])))
      .catch(error => console.error('Failed to tell which windows were restored:', error));
  }

  const unknownTabs = tabs.filter(tab => !times.has(tab.id));
  unknownTabs.forEach(tab => times.set(tab.id, { created: getEarliestKnownTime(tab) }));
  const neverHeard = [...times.values()].filter(time => !time.quietSince); // Also those that an earlier version has stored
  neverHeard.forEach(time => { time.quietSince = Date.now(); });
  // What has just happened may have started the service worker
  const now = Date.now();
  const hasLeft = noteLeftTabs(times, tabs, now);
  // A tab that was playing when Chrome was closed did so at least until it was last stored
  const heard = tabs.filter(tab => {
    const time = times.get(tab.id);
    noteSite(time, getSite(tab), now);
    return noteSound(time, Boolean(tab.audible), now, isSameSession ? now : savedAt);
  });

  if (tabs.length === 0) loading = null; // Chrome has no window yet: look again when it has
  else if (neverHeard.length > 0 || hasLeft || heard.length > 0 || !isSameSession) scheduleSave();
  return times;
}

/** What is stored of the times of a tab. Its website is not: that of a private tab must not be */
const pickTimes = ({ created, active, leftAt, quietSince, playingSince, played }) => ({ created, active, leftAt, quietSince, playingSince, played });

/**
 * Notes that a tab has started or stopped playing sound.
 *
 * @param {Object} time - Is updated
 * @param {boolean} audible - Whether it plays now
 * @param {number} now
 * @param {number} [playedUntil] - If it has stopped: until when it has played for certain
 * @returns {boolean} Whether there is anything new to store
 */
function noteSound(time, audible, now, playedUntil = now) {
  if (audible === Boolean(time.playingSince)) return false;
  if (audible) {
    time.playingSince = now;
  } else {
    time.played = getPlayed(time, playedUntil);
    time.playingSince = undefined;
    time.quietSince = now;
  }
  return true;
}

/** How long a tab has played sound, with what it is playing now */
function getPlayed({ played = 0, playingSince }, now) {
  const current = playingSince ? now - playingSince : 0;
  return played + (current >= MIN_PLAYING_MS ? current : 0);
}

/** Notes on which website a tab is. What another one has played says nothing about this one */
function noteSite(time, site, now) {
  if (!site) return; // Its page has not answered yet
  if (time.site && time.site !== site) {
    time.played = 0;
    if (time.playingSince) time.playingSince = now;
  }
  time.site = site;
}

const getSite = tab => (getUrl(tab) ? extractDomain(getUrl(tab)) : undefined);

/**
 * Notes which tabs the user has left: they were the active one of a window, and are not any more.
 *
 * @param {Map} times - Is updated
 * @param {Object[]} openTabs - All tabs that are active now, or all tabs
 * @param {number} now - When they were left, if they were
 * @returns {boolean} Whether there is anything new to store
 */
function noteLeftTabs(times, openTabs, now) {
  const activeIds = new Set(openTabs.filter(tab => tab.active).map(tab => tab.id));
  let hasChanged = false;
  for (const [id, time] of times) {
    const active = activeIds.has(id);
    if (active === Boolean(time.active)) continue;
    if (!active) time.leftAt = now;
    time.active = active;
    hasChanged = true;
  }
  return hasChanged;
}

const getEarliestKnownTime = tab => Math.min(tab.lastAccessed || Infinity, Date.now());

const getUrl = tab => tab.url || tab.pendingUrl; // A tab has no address of its own until its page answers

/**
 * Finds the windows of an earlier session of Chrome that are open again, and their tabs.
 *
 * @param {Object[]} savedTabs - What was stored in that session
 * @param {Object[]} openTabs - The tabs that are open now
 * @param {number} savedAt - When `savedTabs` was stored
 * @returns {{oldId: number, newId: number, tabs: Array}[]} IDs of each window, then and now. `tabs` has
 *   [ID of the open tab, its times from the earlier session]
 */
function findRestoredWindows(savedTabs, openTabs, savedAt) {
  const savedWindows = groupByWindow(savedTabs);
  const usedBefore = new Set(openTabs.filter(tab => tab.lastAccessed <= savedAt).map(tab => tab.id));
  return groupByWindow(openTabs).flatMap(openWindow => {
    const candidates = savedWindows
      .map(savedWindow => ({ savedWindow, matches: matchTabs(savedWindow, openWindow) }))
      .filter(({ savedWindow, matches }) => matches.length >= 2 && matches.length > savedWindow.length / 2)
      .filter(({ matches }) => matches.some(([tabId]) => usedBefore.has(tabId)))
      .sort((a, b) => b.matches.length - a.matches.length);
    if (candidates.length === 0) return [];
    const [{ savedWindow, matches }] = candidates;
    return [{ oldId: savedWindow[0].windowId, newId: openWindow[0].windowId, tabs: matches }];
  });
}

function groupByWindow(tabs) {
  const windows = new Map();
  for (const tab of tabs) {
    if (!windows.has(tab.windowId)) windows.set(tab.windowId, []);
    windows.get(tab.windowId).push(tab);
  }
  return [...windows.values()];
}

/** Pairs the tabs that show the same page, in their order: [ID of the open tab, times] */
function matchTabs(savedWindow, openWindow) {
  const left = [...savedWindow];
  return openWindow.flatMap(tab => {
    const index = left.findIndex(({ url }) => url && url === getUrl(tab));
    return index === -1 ? [] : [[tab.id, pickTimes(left.splice(index, 1)[0])]];
  });
}

/** As scheduleSave(), but later: there may be the next change right away */
function scheduleSoundSave() {
  if (saveDelay === null) return;
  soundSaveTimer ??= setTimeout(() => {
    soundSaveTimer = null;
    scheduleSave();
  }, saveDelay * SOUND_SAVE_DELAYS);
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
  const resetsBefore = resets;
  const [tabs, times] = await Promise.all([chrome.tabs.query({}), load()]);
  if (resets !== resetsBefore) return; // The stored data is being deleted
  // The last window was closed. Chrome may restore it later, so what is stored is still needed.
  if (tabs.length === 0) return;

  noteLeftTabs(times, tabs, Date.now());
  await chrome.storage.local.set({
    [SAVED_AT_KEY]: Date.now(),
    [STORAGE_KEY]: tabs.map(tab => ({
      id: tab.id,
      windowId: tab.windowId,
      url: isWorthStoring(tab) ? getUrl(tab) : undefined,
      ...pickTimes(times.get(tab.id) ?? { created: getEarliestKnownTime(tab), active: tab.active, quietSince: Date.now() })
    }))
  });
}

/** The addresses of private windows are never written to the disk */
const isWorthStoring = tab => !tab.incognito && getUrl(tab)?.length <= MAX_URL_LENGTH;

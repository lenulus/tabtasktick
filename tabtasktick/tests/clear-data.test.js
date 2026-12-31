/**
 * "Clear All Data" has to delete everything, also what services keep in memory: they would write
 * it back later. Runs the real services on an in-memory browser and database.
 */

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { jest } from '@jest/globals';
import { createFakeBrowser } from './utils/fake-browser.js';

const HOUR = 60 * 60 * 1000;
const DELAY = 20; // How soon changes to an open collection are saved
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

let browser, Clear, ClosedTabs, TabActions, Snooze, Backups, Sync, Windows, Collections, Capture, TabTimes, db;

beforeEach(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  globalThis.indexedDB = new IDBFactory();
  browser = createFakeBrowser();
  Object.assign(browser.chrome.runtime, { sendMessage: async () => {}, getURL: path => `chrome-extension://id/${path}` });
  globalThis.chrome = browser.chrome;

  jest.resetModules();
  Clear = await import('../services/execution/ClearDataService.js');
  ClosedTabs = await import('../services/execution/ClosedTabsService.js');
  TabActions = await import('../services/execution/TabActionsService.js');
  Snooze = await import('../services/execution/SnoozeService.js');
  Backups = await import('../services/execution/ScheduledExportService.js');
  Sync = await import('../services/execution/ProgressiveSyncService.js');
  Windows = await import('../services/execution/WindowService.js');
  Collections = await import('../services/execution/CollectionService.js');
  Capture = await import('../services/execution/CaptureWindowService.js');
  TabTimes = await import('../services/execution/TabTimeService.js');
  db = await import('../services/utils/db.js');
});

afterEach(() => {
  browser.removeListeners();
  db.closeDB();
  jest.restoreAllMocks();
});

/** A user with an open collection, two snoozed tabs, a backup schedule and settings */
async function useExtension() {
  const loose = browser.openWindow(['https://a.test/1', 'https://a.test/2', 'https://a.test/3']);
  const work = browser.openWindow(['https://b.test/1', 'https://b.test/2']);

  const { collection } = await Capture.captureWindow({ windowId: work.id, metadata: { name: 'Work' } });
  await Collections.updateCollectionSettings(collection.id, { syncDebounceMs: DELAY });
  await Sync.trackCollection(collection.id);
  await Snooze.snoozeTabs(loose.tabIds.slice(0, 2), Date.now() + HOUR);
  await Backups.enableScheduledExports({ frequency: 'daily', time: '02:00', retention: 3 });
  await chrome.storage.local.set({ settings: { skipPinnedByDefault: false } });
  await chrome.storage.session.set({ example: { 1: 2 } });

  return { looseTabId: loose.tabIds[2], workWindowId: work.id };
}

async function savedItems() {
  const { collections, folders, tabs, tasks } = await db.getDBStats();
  return collections.total + folders.total + tabs.total + tasks.total;
}

test('deletes collections, snoozed tabs, settings and all schedules', async () => {
  await useExtension();
  expect(await savedItems()).toBeGreaterThan(2);
  expect(browser.storage).toMatchObject({ snoozedTabs: [{}, {}], settings: {} });
  expect(browser.alarms.size).toBe(3); // Next wake-up, periodic check, backup

  await Clear.clearAllData();

  expect(await savedItems()).toBe(0);
  expect(browser.storage).toEqual({});
  expect(await chrome.storage.session.get()).toEqual({});
  expect(browser.alarms.size).toBe(0);
});

test('deleted snoozed tabs do not come back with the next snooze', async () => {
  const { looseTabId } = await useExtension();
  await Clear.clearAllData();

  await Snooze.snoozeTabs([looseTabId], Date.now() + HOUR);

  expect(browser.storage.snoozedTabs.map(tab => tab.url)).toEqual(['https://a.test/3']);
});

test('closed tabs are forgotten', async () => {
  await ClosedTabs.initialize();
  const { tabIds: [tabId] } = browser.openWindow(['https://c.test/1', 'https://c.test/2']);
  await TabActions.closeTabs([tabId], { closedBy: { type: 'user', time: Date.now() } });
  await wait(DELAY);
  const [closedTab] = await ClosedTabs.getClosedTabs();
  expect(closedTab).toMatchObject({ url: 'https://c.test/1' });

  await Clear.clearAllData();

  expect(await ClosedTabs.getClosedTabs()).toEqual([]);
  expect(await ClosedTabs.reopenTabs([closedTab.id])).toEqual({ reopened: [], failed: [] });
});

test('a deleted collection is not saved again when its window changes', async () => {
  const { workWindowId } = await useExtension();
  await chrome.tabs.create({ windowId: workWindowId, url: 'https://b.test/not-saved-yet' });
  await Clear.clearAllData();
  expect(Object.keys(Sync.getSettingsCache())).toEqual([]);

  await chrome.tabs.create({ windowId: workWindowId, url: 'https://b.test/later' });
  await wait(DELAY * 6);

  expect(await savedItems()).toBe(0);
  expect(await Windows.getCollectionForWindow(workWindowId)).toBeNull();
});

test('a collection that is just being saved is forgotten as well', async () => {
  const { workWindowId } = await useExtension();
  const [id] = Object.keys(Sync.getSettingsCache());
  const getWindow = chrome.windows.get;
  chrome.windows.get = async (...args) => { await wait(DELAY); return getWindow(...args); };

  const saving = Sync.syncCollectionFromWindow(id).catch(() => {}); // The collection is gone when it wants to save
  await wait(DELAY / 4);
  await Clear.clearAllData();
  await saving;

  expect(Sync.getSettingsCache()).toEqual({});
  expect(await savedItems()).toBe(0);
  expect(await Windows.getCollectionForWindow(workWindowId)).toBeNull();
});

test('the note of a tab that has left its collection does not come back', async () => {
  const { workWindowId } = await useExtension();
  const collection = await Windows.getCollectionForWindow(workWindowId);
  const { getCompleteCollection } = await import('../services/utils/storage-queries.js');
  const { updateTab } = await import('../services/execution/TabService.js');
  const saved = (await getCompleteCollection(collection.id)).tabs[0];
  await updateTab(saved.id, { note: 'secret' });
  const other = browser.openWindow(['https://c.test/']);
  await chrome.tabs.move(saved.tabId, { windowId: other.id, index: -1 });
  await wait(DELAY * 6); // The note is kept for the tab

  await Clear.clearAllData();

  const { collection: next } = await Capture.captureWindow({ windowId: other.id, metadata: { name: 'Next' } });
  await Collections.updateCollectionSettings(next.id, { syncDebounceMs: DELAY });
  await Sync.trackCollection(next.id);
  await chrome.tabs.move(saved.tabId, { windowId: workWindowId, index: -1 });
  await wait(DELAY * 6);
  await chrome.tabs.move(saved.tabId, { windowId: other.id, index: -1 });
  await wait(DELAY * 6);
  expect((await getCompleteCollection(next.id)).tabs.filter(tab => tab.note)).toEqual([]);
});

test('when tabs were opened is not written back', async () => {
  const { looseTabId } = await useExtension();
  await TabTimes.initialize({ saveDelayMs: DELAY });
  await TabTimes.setCreationTime(looseTabId, 1); // Changes something that is not stored yet
  await Clear.clearAllData();
  await wait(DELAY * 3);

  expect(browser.storage).toEqual({});
  expect((await TabTimes.getCreationTimes()).get(looseTabId)).toBeGreaterThan(1);
});

describe('when tabs were opened does not come back if, while it is deleted,', () => {
  let looseTabId;

  beforeEach(async () => {
    ({ looseTabId } = await useExtension());
    await TabTimes.initialize({ saveDelayMs: DELAY });
    await TabTimes.setCreationTime(looseTabId, 1);
  });

  const expectForgotten = async () => {
    await wait(DELAY * 4);
    expect((await TabTimes.getCreationTimes()).get(looseTabId)).toBeGreaterThan(1);
    expect((browser.storage.tabTimes ?? []).filter(({ created }) => created === 1)).toEqual([]);
  };

  test('the user switches to another tab', async () => {
    await wait(DELAY * 3); // Until it is stored
    const clear = chrome.storage.local.clear;
    chrome.storage.local.clear = async () => {
      await chrome.tabs.update(looseTabId, { active: true });
      await wait(DELAY / 2);
      return clear();
    };

    await Clear.clearAllData();
    await expectForgotten();
  });

  test('it is just being saved', async () => {
    await wait(DELAY * 3);
    await TabTimes.setCreationTime(looseTabId, 1); // Saves it once more
    const query = chrome.tabs.query;
    let startSaving, answer;
    const saving = new Promise(resolve => { startSaving = resolve; });
    chrome.tabs.query = async (...args) => {
      chrome.tabs.query = query;
      startSaving();
      await new Promise(resolve => { answer = resolve; });
      return query(...args);
    };
    await saving;

    const clear = chrome.storage.local.clear;
    chrome.storage.local.clear = async () => {
      await clear();
      answer();
    };
    await Clear.clearAllData();
    await expectForgotten();
  });
});

test('leaves the open tabs alone', async () => {
  await useExtension();
  await Clear.clearAllData();

  expect(browser.view().map(({ urls }) => urls)).toEqual([['https://a.test/3'], ['https://b.test/1', 'https://b.test/2']]);
});

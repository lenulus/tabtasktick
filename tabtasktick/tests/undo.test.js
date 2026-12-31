/**
 * Taking back what was done to many tabs at once, with the real services on an in-memory browser and
 * database. tests/e2e/health-report.spec.js checks it in Chrome.
 */

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { jest } from '@jest/globals';
import { createFakeBrowser } from './utils/fake-browser.js';

let browser, Undo, ClosedTabs, TabActions, TabTimes, Snooze, groupTabs, db;

beforeEach(async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  globalThis.indexedDB = new IDBFactory();
  browser = createFakeBrowser();
  globalThis.chrome = browser.chrome;
  await startWorker();
});

afterEach(async () => {
  browser.removeListeners();
  await settled();
  db.closeDB();
  jest.restoreAllMocks();
});

/** Waits until Chrome has reported everything and the services have stored it */
async function settled() {
  for (let i = 0; i < 20; i++) await new Promise(resolve => setTimeout(resolve, 0));
}

/** Starts the services like a new service worker: nothing in memory, storage as it was left */
async function startWorker() {
  browser.removeListeners();
  await settled();
  db?.closeDB();
  jest.resetModules();
  Undo = await import('../services/execution/UndoService.js');
  ClosedTabs = await import('../services/execution/ClosedTabsService.js');
  TabActions = await import('../services/execution/TabActionsService.js');
  TabTimes = await import('../services/execution/TabTimeService.js');
  Snooze = await import('../services/execution/SnoozeService.js');
  ({ groupTabs } = await import('../services/execution/groupTabs.js'));
  db = await import('../services/utils/db.js');
  Undo.initialize();
  await TabTimes.initialize({ saveDelayMs: 0, onWindowsRestored: ClosedTabs.followWindows });
  await ClosedTabs.initialize();
}

const pages = (...names) => names.map(name => `https://${name}.test/`);
const site = (host, count) => Array.from({ length: count }, (_, i) => `https://${host}.test/${i + 1}`);

/** Groups the tabs by domain and returns what "Undo" needs */
async function groupByDomain(tabIds, options) {
  const before = await Undo.takeSnapshot();
  await groupTabs(tabIds, { byDomain: true, perWindow: true, ...options });
  return Undo.remember(before, { groupedTabIds: tabIds });
}

describe('undoing a grouping', () => {
  test('puts every tab back into its place', async () => {
    const { tabIds } = browser.openWindow(['https://a.test/1', 'https://b.test/1', 'https://a.test/2', 'https://b.test/2', 'https://a.test/3']);
    const before = browser.view();
    const undoId = await groupByDomain(tabIds);
    expect(browser.view()[0].urls).not.toEqual(before[0].urls);
    expect(browser.view()[0].groups).toHaveLength(2);

    expect(await Undo.undo(undoId)).toEqual({ reopened: 0, woken: 0, ungrouped: 5, failed: 0 });
    expect(browser.view()).toEqual(before);
  });

  test('puts tabs back into the group in which they were, and makes it again if it is gone', async () => {
    const own = { title: 'My project', color: 'pink', collapsed: true };
    const { tabIds } = browser.openWindow([...site('a', 2), ...site('b', 2), 'https://a.test/3'], { group: own, grouped: 4 });
    const undoId = await groupByDomain(tabIds);
    expect(browser.view()[0].groups.map(group => group.title)).not.toContain('My project');

    await Undo.undo(undoId);
    expect(browser.view()[0]).toMatchObject({
      urls: [...site('a', 2), ...site('b', 2), 'https://a.test/3'],
      groups: [{ title: 'My project', color: 'pink', size: 4 }]
    });
    expect(await chrome.tabGroups.query({})).toMatchObject([{ collapsed: true }]);
  });

  test('puts tabs back into a group that still has others', async () => {
    const urls = ['https://a.test/1', 'https://a.test/2', 'https://b.test/1', 'https://a.test/3'];
    const { tabIds } = browser.openWindow(urls, { group: { title: 'Mine', color: 'red' }, grouped: 3 });
    const undoId = await groupByDomain([tabIds[1], tabIds[3]]);
    expect(browser.view()[0].groups).toMatchObject([{ title: 'Mine', size: 2 }, { title: 'a.test', size: 2 }]);
    await Undo.undo(undoId);
    expect(browser.view()[0]).toMatchObject({ urls, groups: [{ title: 'Mine', size: 3 }] });
  });

  test('leaves tabs alone that were in the group before', async () => {
    const { tabIds } = browser.openWindow(site('a', 4), { group: { title: 'a.test', color: 'red' }, grouped: 2 });
    const undoId = await groupByDomain(tabIds);
    expect(browser.view()[0].groups).toMatchObject([{ size: 4 }]);
    expect(await Undo.undo(undoId)).toMatchObject({ ungrouped: 2 });
    expect(browser.view()[0]).toMatchObject({ urls: site('a', 4), groups: [{ title: 'a.test', size: 2 }] });
  });

  test('leaves alone what the user has changed since then', async () => {
    const { id: windowId, tabIds } = browser.openWindow(['https://a.test/1', 'https://b.test/1', 'https://a.test/2', 'https://b.test/2', 'https://a.test/3']);
    const undoId = await groupByDomain(tabIds);
    await chrome.tabs.remove(tabIds[0]);
    const own = await chrome.tabs.group({ tabIds: [tabIds[1]], createProperties: { windowId } }); // Moved to another group
    await chrome.tabs.create({ windowId, url: 'https://new.test/', active: false });

    expect(await Undo.undo(undoId)).toMatchObject({ ungrouped: 3 });
    expect((await chrome.tabs.get(tabIds[1])).groupId).toBe(own);
    const { urls, groups } = browser.view()[0];
    expect(groups).toHaveLength(1);
    expect(urls.filter(url => url !== 'https://new.test/')).toEqual(['https://b.test/1', 'https://a.test/2', 'https://b.test/2', 'https://a.test/3']);
  });

  test('knows tabs that were suspended since then, and works after the service worker was stopped', async () => {
    const { tabIds } = browser.openWindow(['https://a.test/1', 'https://b.test/1', 'https://a.test/2']); // One tab alone is not grouped
    const before = browser.view();
    const undoId = await groupByDomain(tabIds);
    await chrome.tabs.discard(tabIds[2]);
    await settled();
    await startWorker();
    expect(await Undo.undo(undoId)).toMatchObject({ ungrouped: 2 });
    expect(browser.view()).toEqual(before);
  });

  test('works in each window on its own', async () => {
    const first = browser.openWindow(['https://a.test/1', 'https://b.test/1', 'https://a.test/2']);
    const second = browser.openWindow(['https://c.test/1', 'https://a.test/3', 'https://c.test/2']);
    const before = browser.view();
    const undoId = await groupByDomain([...first.tabIds, ...second.tabIds]);
    await Undo.undo(undoId);
    expect(browser.view()).toEqual(before);
  });
});

test('undoing opens closed tabs again, in their place', async () => {
  const { tabIds } = browser.openWindow(pages('a', 'b', 'c', 'd'));
  const time = Date.now();
  const before = await Undo.takeSnapshot();
  await TabActions.closeTabs([tabIds[1], tabIds[2]], { closedBy: { type: 'report', ruleName: 'Close old tabs', time } });
  const undoId = await Undo.remember(before, { closedAt: time });
  await settled();
  expect(browser.allUrls()).toEqual(pages('a', 'd'));

  expect(await Undo.undo(undoId)).toMatchObject({ reopened: 2, failed: 0 });
  expect(browser.allUrls()).toEqual(pages('a', 'b', 'c', 'd'));
  expect(await ClosedTabs.getClosedTabs()).toEqual([]);
});

test('undoing wakes snoozed tabs, in their place and group', async () => {
  const { tabIds } = browser.openWindow(pages('a', 'b', 'c', 'd'), { group: { title: 'Read', color: 'cyan' }, grouped: 2 });
  const before = await Undo.takeSnapshot();
  await Snooze.snoozeTabs([tabIds[0], tabIds[2]], Date.now() + 60 * 60 * 1000, { reason: 'rule' });
  const undoId = await Undo.remember(before, { snoozedTabs: await Snooze.getSnoozedTabs() });
  await settled();
  expect(browser.allUrls()).toEqual(pages('b', 'd'));

  expect(await Undo.undo(undoId)).toEqual({ reopened: 0, woken: 2, ungrouped: 0, failed: 0 });
  expect(browser.view()[0]).toMatchObject({ urls: pages('a', 'b', 'c', 'd'), groups: [{ title: 'Read', size: 2 }] });
  expect(await Snooze.getSnoozedTabs()).toEqual([]);
});

test('says how many tabs could not be opened again', async () => {
  const { tabIds } = browser.openWindow(pages('a', 'b', 'c'));
  const time = Date.now();
  const before = await Undo.takeSnapshot();
  await TabActions.closeTabs([tabIds[1]], { closedBy: { type: 'user', time } });
  const undoId = await Undo.remember(before, { closedAt: time });
  await settled();
  browser.unopenableUrls.add('https://b.test/');
  expect(await Undo.undo(undoId)).toMatchObject({ reopened: 0, failed: 1 });
});

test('works once, and only for the last 20', async () => {
  const { tabIds } = browser.openWindow(site('a', 2));
  const undoId = await groupByDomain(tabIds);
  expect(await Undo.getUndoData(undoId)).toEqual({});
  await Undo.undo(undoId);
  expect(await Undo.getUndoData(undoId)).toBeNull();
  await expect(Undo.undo(undoId)).rejects.toThrow('can no longer be undone');

  const before = await Undo.takeSnapshot();
  const oldest = await Undo.remember(before, { data: { name: 'First' } });
  expect(await Undo.getUndoData(oldest)).toEqual({ name: 'First' });
  for (let i = 0; i < 20; i++) await Undo.remember(before, {});
  expect(await Undo.getUndoData(oldest)).toBeNull();
});

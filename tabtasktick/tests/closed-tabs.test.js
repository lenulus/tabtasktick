/**
 * The list of tabs that the extension has closed, and opening them again. Runs the real services on
 * an in-memory browser and database. tests/e2e/closed-tabs.spec.js checks it in Chrome.
 */

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { jest } from '@jest/globals';
import { createFakeBrowser } from './utils/fake-browser.js';

const DAY = 24 * 60 * 60 * 1000;
const RULE = { type: 'rule', time: 1000, ruleId: 'r1', ruleName: 'Close old tabs' };

let browser, ClosedTabs, TabActions, Windows, TabTimes, Duplicates, Snooze, db, now;

beforeEach(async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  now = Date.parse('2030-01-01T12:00:00Z');
  RULE.time = now;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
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
  ClosedTabs = await import('../services/execution/ClosedTabsService.js');
  TabActions = await import('../services/execution/TabActionsService.js');
  Windows = await import('../services/execution/WindowService.js');
  TabTimes = await import('../services/execution/TabTimeService.js');
  Duplicates = await import('../services/execution/DeduplicationOrchestrator.js');
  Snooze = await import('../services/execution/SnoozeService.js');
  db = await import('../services/utils/db.js');
  await TabTimes.initialize({ saveDelayMs: 0, onWindowsRestored: ClosedTabs.followWindows });
  await ClosedTabs.initialize();
}

const page = name => `https://${name}.test/`;
const pages = (...names) => names.map(page);

async function closedPages() {
  await settled();
  return (await ClosedTabs.getClosedTabs()).map(({ url }) => url);
}

async function idsOf(...urls) {
  await settled();
  const closedTabs = await ClosedTabs.getClosedTabs();
  return urls.map(url => closedTabs.find(closedTab => closedTab.url === url).id);
}

const reopen = async (...urls) => ClosedTabs.reopenTabs(await idsOf(...urls));

describe('what is remembered', () => {
  test('a closed tab, with its place, its group, and why it was closed', async () => {
    const { id: windowId, tabIds } = browser.openWindow(pages('a', 'b', 'c'), { group: { title: 'Work', color: 'blue' }, grouped: 2 });
    await TabActions.closeTabs([tabIds[1]], { closedBy: RULE });
    await settled();

    expect(await ClosedTabs.getClosedTabs()).toEqual([expect.objectContaining({
      url: page('b'),
      title: page('b'),
      pinned: false,
      windowId,
      index: 1,
      isWholeWindow: false,
      group: expect.objectContaining({ title: 'Work', color: 'blue', collapsed: false }),
      closedAt: RULE.time,
      closedBy: { type: 'rule', ruleId: 'r1', ruleName: 'Close old tabs' }
    })]);
  });

  test('all copies that "Close Duplicates" closes, and not the one that stays', async () => {
    browser.openWindow(pages('a', 'a', 'b', 'a'));
    const closedBy = { type: 'duplicates', time: now };
    await Duplicates.deduplicate({ scope: 'global', strategy: 'oldest', closedBy, dryRun: true });
    expect(await closedPages()).toEqual([]);

    await Duplicates.deduplicate({ scope: 'global', strategy: 'oldest', closedBy });
    expect(await closedPages()).toEqual(pages('a', 'a'));
    expect(browser.allUrls()).toEqual(pages('a', 'b'));
  });

  test('all tabs of a closed window', async () => {
    const { id } = browser.openWindow(pages('a', 'b'));
    browser.openWindow(pages('c'));
    await Windows.closeWindow(id, { closedBy: { type: 'user', time: now } });

    expect(await closedPages()).toEqual(pages('a', 'b'));
    expect((await ClosedTabs.getClosedTabs()).every(({ isWholeWindow }) => isWholeWindow)).toBe(true);
  });

  test('no private tabs, no empty tabs, no snoozed tabs, and none that the user closes', async () => {
    const secret = browser.openWindow(pages('secret'), { incognito: true });
    const { tabIds } = browser.openWindow(['chrome://newtab/', 'about:blank', page('snoozed'), page('by-hand'), page('a')]);
    await TabActions.closeTabs([...secret.tabIds, tabIds[0], tabIds[1]], { closedBy: RULE });
    await Snooze.snoozeTabs([tabIds[2]], now + DAY);
    await chrome.tabs.remove(tabIds[3]);

    expect(await closedPages()).toEqual([]);
    expect(browser.allUrls()).toEqual(pages('a'));
  });

  test('not a tab that stays open because the user answers "Leave site?" with no', async () => {
    const { tabIds } = browser.openWindow(pages('a', 'b'));
    const remove = jest.spyOn(chrome.tabs, 'remove').mockReturnValue(new Promise(() => {}));
    TabActions.closeTabs([tabIds[0]], { closedBy: RULE });
    await settled();
    remove.mockRestore();
    expect(await closedPages()).toEqual([]);

    now += 10 * 60 * 1000; // Later, the user closes it
    await chrome.tabs.remove(tabIds[0]);
    expect(await closedPages()).toEqual([]);
  });

  test('not a tab that could not be closed', async () => {
    const { tabIds } = browser.openWindow(pages('a', 'b'));
    const remove = jest.spyOn(chrome.tabs, 'remove').mockRejectedValue(new Error('Tabs cannot be edited right now'));
    const { errors } = await TabActions.closeTabs([tabIds[0]], { closedBy: RULE });
    remove.mockRestore();
    expect(errors).toHaveLength(1);

    await chrome.tabs.remove(tabIds[0]);
    expect(await closedPages()).toEqual([]);
  });

  test('tabs are closed even if they cannot be remembered', async () => {
    const { tabIds } = browser.openWindow(pages('a', 'b'));
    jest.spyOn(chrome.tabGroups, 'query').mockRejectedValueOnce(new Error('Broken'));
    expect(await TabActions.closeTabs([tabIds[0]], { closedBy: RULE })).toMatchObject({ closed: [tabIds[0]] });
  });

  test('for 30 days, the latest first', async () => {
    const { tabIds } = browser.openWindow(pages('a', 'b', 'c', 'd'));
    for (const tabId of tabIds.slice(0, 3)) {
      await TabActions.closeTabs([tabId], { closedBy: { type: 'user', time: now } });
      await settled();
      now += 10 * DAY;
    }
    expect(await closedPages()).toEqual(pages('c', 'b')); // The first was closed exactly 30 days ago

    now += 5 * DAY;
    await startWorker();
    now -= 15 * DAY; // It is not only hidden
    expect(await closedPages()).toEqual(pages('c', 'b'));
  });

  test('can be read from a time on, which is all that the popup needs', async () => {
    const { tabIds } = browser.openWindow(pages('a', 'b', 'c', 'd'));
    const times = [];
    for (const tabId of tabIds.slice(0, 3)) {
      times.push(now);
      await TabActions.closeTabs([tabId], { closedBy: { type: 'user', time: now } });
      await settled();
      now += DAY;
    }
    const since = async time => (await ClosedTabs.getClosedTabs({ since: time })).map(({ url }) => url);
    expect(await since(times[1])).toEqual(pages('c', 'b')); // Including those of that moment
    expect(await since(times[1] + 1)).toEqual(pages('c'));
    expect(await since(now)).toEqual([]);
  });

  test('the oldest go if there are too many', async () => {
    const { pruneClosedTabs, saveClosedTabs } = await import('../services/utils/storage-queries.js');
    await saveClosedTabs([1, 2, 3, 4].map(n => ({ id: `${now + n}-x`, url: page(n), closedAt: now + n })));
    await pruneClosedTabs({ before: now, maxCount: 2 });
    expect(await closedPages()).toEqual(pages(4, 3));
  });

  test('until the user clears the list', async () => {
    const { tabIds } = browser.openWindow(pages('a', 'b'));
    await TabActions.closeTabs([tabIds[0]], { closedBy: RULE });
    await settled();
    await ClosedTabs.clearClosedTabs();
    expect(await closedPages()).toEqual([]);
  });
});

describe('opening again', () => {
  test('in the same window, place and group, without taking the focus', async () => {
    const { id, tabIds } = browser.openWindow(pages('a', 'b', 'c', 'd'), { group: { title: 'Work', color: 'blue' }, grouped: 3 });
    browser.openWindow(pages('x'), { focused: true });
    await TabActions.closeTabs([tabIds[1]], { closedBy: RULE });

    const { reopened, failed } = await reopen(page('b'));
    expect(failed).toEqual([]);
    expect(await chrome.tabs.get(reopened[0].tabId)).toMatchObject({ url: page('b'), windowId: id, active: false });
    expect(browser.view()[0]).toMatchObject({ urls: pages('a', 'b', 'c', 'd'), groups: [{ title: 'Work', size: 3 }] });
    expect(await chrome.windows.getLastFocused()).not.toMatchObject({ id });
    expect(await closedPages()).toEqual([]);
  });

  test('not in a group in which it was not', async () => {
    const { tabIds } = browser.openWindow(pages('loose', 'a', 'b'));
    await TabActions.closeTabs([tabIds[0]], { closedBy: RULE });
    await settled();
    await chrome.tabs.group({ tabIds: tabIds.slice(1), createProperties: { windowId: browser.view()[0].id } });
    await chrome.tabs.create({ windowId: browser.view()[0].id, url: page('first'), index: 0 });
    const [closedTab] = await ClosedTabs.getClosedTabs();
    const { saveClosedTabs } = await import('../services/utils/storage-queries.js');
    await saveClosedTabs([{ ...closedTab, index: 2 }]); // Between a and b

    const { reopened: [{ tabId }] } = await reopen(page('loose'));
    expect(await chrome.tabs.get(tabId)).toMatchObject({ groupId: -1 });
  });

  test('a group that is gone is created again, once for all of its tabs', async () => {
    const { tabIds } = browser.openWindow(pages('a', 'b', 'c'), { group: { title: 'Work', color: 'blue', collapsed: true }, grouped: 2 });
    await TabActions.closeTabs(tabIds.slice(0, 2), { closedBy: RULE });
    expect(browser.view()[0].groups).toEqual([]);
    await settled();

    await reopen(page('a'));
    await reopen(page('b')); // Later, on its own
    expect(browser.view()[0]).toMatchObject({ urls: pages('a', 'b', 'c'), groups: [{ title: 'Work', color: 'blue', size: 2 }] });
  });

  test('a window that was closed comes back as a window, with its groups and pinned tabs', async () => {
    const work = browser.openWindow(pages('a', 'b', 'c'), { group: { title: 'Work', color: 'blue' }, grouped: 1 });
    await chrome.tabs.update(work.tabIds[2], { pinned: true });
    const other = browser.openWindow(pages('x'), { focused: true });
    await Windows.closeWindow(work.id, { closedBy: { type: 'user', time: now } });

    await reopen(page('b'));
    await reopen(page('a'), page('c'));
    const [first, second, ...more] = browser.view();
    expect(more).toEqual([]);
    expect(first).toMatchObject({ id: other.id, urls: pages('x') });
    expect([...second.urls].sort()).toEqual(pages('a', 'b', 'c'));
    expect(second.groups).toEqual([{ title: 'Work', color: 'blue', size: 1 }]);
    expect(await chrome.tabs.query({ pinned: true })).toHaveLength(1);
    expect(await chrome.windows.getLastFocused()).toMatchObject({ id: other.id });
  });

  test('single tabs of a window that is gone go to the last window, but never to a private one', async () => {
    const { id, tabIds } = browser.openWindow(pages('a', 'b'));
    await TabActions.closeTabs([tabIds[0]], { closedBy: RULE });
    await settled();
    const normal = browser.openWindow(pages('x'));
    browser.openWindow(pages('secret'), { incognito: true, focused: true });
    await chrome.windows.remove(id);

    await reopen(page('a'));
    expect(browser.view().find(window => window.id === normal.id).urls).toEqual(expect.arrayContaining(pages('a', 'x')));
  });

  test('a page that Chrome does not open is reported and stays in the list', async () => {
    const { tabIds } = browser.openWindow(pages('a', 'broken', 'c'));
    await TabActions.closeTabs(tabIds.slice(0, 2), { closedBy: RULE });
    await settled();
    browser.unopenableUrls.add(page('broken'));

    const ids = await idsOf(page('a'), page('broken'));
    const { reopened, failed } = await ClosedTabs.reopenTabs(ids);
    expect(reopened).toHaveLength(1);
    expect(failed).toEqual([{ id: ids[1], error: expect.stringContaining('Cannot open') }]);
    expect(await closedPages()).toEqual([page('broken')]);
  });

  test('a double click opens a tab once', async () => {
    const { tabIds } = browser.openWindow(pages('a', 'b'));
    await TabActions.closeTabs([tabIds[0]], { closedBy: RULE });
    const ids = await idsOf(page('a'));
    await Promise.all([ClosedTabs.reopenTabs(ids), ClosedTabs.reopenTabs(ids)]);
    expect(browser.allUrls()).toEqual(pages('a', 'b'));
  });

  test('in the old window after a restart of Chrome', async () => {
    const { tabIds } = browser.openWindow(pages('a', 'b', 'c', 'd'), { lastAccessed: now, group: { title: 'Work', color: 'blue' }, grouped: 2 });
    await TabActions.closeTabs([tabIds[1]], { closedBy: RULE });
    await settled();
    now += DAY;

    browser.removeListeners();
    browser.closeAllWindows();
    const restored = browser.openWindow(pages('a', 'c', 'd'), { lastAccessed: now - DAY, group: { title: 'Work', color: 'blue' }, grouped: 1 });
    browser.openWindow(pages('new'), { focused: true, lastAccessed: now });
    await startWorker();
    await settled();

    await reopen(page('b'));
    expect(browser.view()[0]).toMatchObject({ id: restored.id, urls: pages('a', 'b', 'c', 'd'), groups: [{ title: 'Work', size: 2 }] });
  });
});

describe('rules that run on their own', () => {
  const spared = async () => {
    const tabs = await chrome.tabs.query({});
    const left = await ClosedTabs.withoutReopenedTabs(tabs);
    return tabs.filter(tab => !left.includes(tab)).map(tab => tab.url);
  };

  test('leave a tab alone that was opened again, also when it is suspended or the service worker has stopped', async () => {
    const { tabIds } = browser.openWindow(pages('a', 'b', 'c'));
    await TabActions.closeTabs([tabIds[0]], { closedBy: RULE });
    expect(await spared()).toEqual([]);

    const { reopened: [{ tabId }] } = await reopen(page('a'));
    expect(await spared()).toEqual([page('a')]);

    const { id } = await chrome.tabs.discard(tabId);
    await settled();
    await startWorker();
    expect(await spared()).toEqual([page('a')]);

    await chrome.tabs.remove(id);
    await settled();
    expect(await chrome.storage.session.get('reopenedTabs')).toEqual({ reopenedTabs: [] });
  });
});

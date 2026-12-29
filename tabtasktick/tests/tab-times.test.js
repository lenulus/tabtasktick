/**
 * When a tab was opened: also after the service worker has stopped and after a restart of Chrome.
 * Runs the real service on an in-memory browser. tests/e2e/tab-age.spec.js checks it in Chrome.
 */

import { jest } from '@jest/globals';
import { createFakeBrowser } from './utils/fake-browser.js';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const START = Date.parse('2030-01-01T12:00:00Z');
const SAVE_DELAY = 10;

let browser, TabTimes, now;

beforeEach(async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  now = START;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  browser = createFakeBrowser();
  globalThis.chrome = browser.chrome;
});

afterEach(() => {
  TabTimes?.reset();
  jest.restoreAllMocks();
});

/** Starts the service like a new service worker: nothing in memory, storage as it was left */
async function startWorker() {
  browser.removeListeners();
  TabTimes?.reset();
  jest.resetModules();
  TabTimes = await import('../services/execution/TabTimeService.js');
  await TabTimes.initialize({ saveDelayMs: SAVE_DELAY });
}

const saved = () => new Promise(resolve => setTimeout(resolve, SAVE_DELAY * 4));
const ageOf = async tabId => now - (await TabTimes.getCreationTimes()).get(tabId);

/** The age in days of each open tab, by address */
async function agesInDays() {
  const tabs = await chrome.tabs.query({});
  return Object.fromEntries(await Promise.all(tabs.map(async tab => [tab.url.replace('https://', ''), await ageOf(tab.id) / DAY])));
}

const openWindow = (urls, options) => browser.openWindow(urls.map(url => `https://${url}`), options);

/** Opens a window of an earlier session again. Chrome knows when its tabs were last used, and shows one of them now */
function restoreWindow(urls, lastAccessed = now - MINUTE) {
  const { tabIds } = openWindow(urls, { lastAccessed });
  return chrome.tabs.update(tabIds[0], { active: true, lastAccessed: now });
}

/** Ends Chrome and starts it again. All windows and tabs have new IDs */
async function restartChrome(openWindows) {
  browser.removeListeners();
  TabTimes.reset();
  browser.closeAllWindows();
  await openWindows();
  await startWorker();
}

const restartAndRestore = windows => restartChrome(() => Promise.all(windows.map(urls => restoreWindow(urls))));

describe('while Chrome is open', () => {
  test('counts from when a tab was opened, not from when it was last used', async () => {
    const { id: windowId } = openWindow(['a.test']);
    await startWorker();
    now += DAY;
    const { id } = await chrome.tabs.create({ windowId, url: 'https://b.test' });
    now += DAY;
    await chrome.tabs.update(id, { active: true, lastAccessed: now });

    expect(await agesInDays()).toEqual({ 'a.test': 2, 'b.test': 1 });
  });

  test('survives the end of the service worker', async () => {
    const { id: windowId, tabIds: [first] } = openWindow(['a.test']);
    await startWorker();
    now += DAY;
    const { id: second } = await chrome.tabs.create({ windowId, url: 'https://b.test' });
    await saved();
    now += DAY;
    await startWorker();
    await startWorker();

    expect([await ageOf(first), await ageOf(second)]).toEqual([2 * DAY, DAY]);
  });

  test('a tab that opens while the service worker starts is new', async () => {
    const { id: windowId } = openWindow(['a.test']);
    await startWorker();
    await saved();
    now += DAY;
    const starting = startWorker();
    const { id } = await chrome.tabs.create({ windowId, url: 'https://b.test' });
    await starting;

    expect(await ageOf(id)).toBe(0);
  });

  test('a suspended tab keeps its age under its new ID', async () => {
    const { tabIds: [id] } = openWindow(['a.test', 'b.test']);
    await startWorker();
    now += DAY;
    const suspended = await chrome.tabs.discard(id);
    await saved();

    expect(suspended.id).not.toBe(id);
    expect(await ageOf(suspended.id)).toBe(DAY);
    await startWorker();
    expect(await ageOf(suspended.id)).toBe(DAY);
  });

  test('closed tabs are forgotten', async () => {
    const { tabIds: [id] } = openWindow(['a.test', 'b.test']);
    await startWorker();
    await chrome.tabs.remove(id);
    await saved();

    expect((await TabTimes.getCreationTimes()).has(id)).toBe(false);
    expect(browser.storage.tabTimes).toMatchObject([{ url: 'https://b.test' }]);
  });

  test('a tab with an unknown past is as old as its last use', async () => {
    const { tabIds: [id] } = openWindow(['a.test']);
    await chrome.tabs.update(id, { lastAccessed: START - DAY });
    await startWorker();

    expect(await ageOf(id)).toBe(DAY);
    await saved();
    await chrome.tabs.update(id, { lastAccessed: now }); // Using it later does not make it younger
    await startWorker();
    expect(await ageOf(id)).toBe(DAY);
  });

  test('changes are stored together, and further changes do not put that off', async () => {
    const { id: windowId, tabIds: [id] } = openWindow(['a.test']);
    await startWorker();
    await saved();
    const set = jest.spyOn(chrome.storage.local, 'set');

    for (let i = 0; i < 20; i++) await chrome.tabs.update(id, { url: `https://a.test/${i}` });
    await chrome.tabs.create({ windowId, url: 'https://b.test' });
    await saved();

    expect(set.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(set.mock.calls.length).toBeLessThan(6);
    expect(browser.storage.tabTimes.map(tab => tab.url)).toEqual(['https://a.test/19', 'https://b.test']);
  });

  test('does not store addresses of private windows and very long ones', async () => {
    const { tabIds: [secret, long] } = openWindow(['secret.test', 'long.test', 'a.test']);
    await chrome.tabs.update(secret, { incognito: true });
    await chrome.tabs.update(long, { url: `data:text/html,${'x'.repeat(3000)}` });
    await startWorker();
    await saved();

    expect(browser.storage.tabTimes.map(tab => tab.url)).toEqual([undefined, undefined, 'https://a.test']);
  });

  test('tries again after the storage could not be read', async () => {
    const { tabIds: [id] } = openWindow(['a.test']);
    jest.spyOn(chrome.storage.local, 'get').mockRejectedValueOnce(new Error('Not now'));
    await expect(startWorker()).rejects.toThrow('Not now');

    expect(await ageOf(id)).toBe(0);
  });
});

describe('after a restart of Chrome', () => {
  /** Two windows: the tabs of the first are 3, 2 and 1 days old, those of the second 1 day */
  async function openWindowsOverDays() {
    const { id: windowId } = openWindow(['a.test']);
    await startWorker();
    for (const url of ['https://b.test', 'https://c.test']) {
      now += DAY;
      await chrome.tabs.create({ windowId, url });
    }
    openWindow(['x.test', 'y.test']);
    now += DAY;
    await saved();
  }

  test('restored tabs keep their age', async () => {
    await openWindowsOverDays();
    await restartAndRestore([['a.test', 'b.test', 'c.test'], ['x.test', 'y.test']]);

    expect(await agesInDays()).toEqual({ 'a.test': 3, 'b.test': 2, 'c.test': 1, 'x.test': 1, 'y.test': 1 });

    await saved();
    now += DAY;
    await startWorker();
    expect(await agesInDays()).toMatchObject({ 'a.test': 4, 'y.test': 2 });
  });

  test('also if only one of the windows comes back', async () => {
    await openWindowsOverDays();
    await restartAndRestore([['x.test', 'y.test']]);

    expect(await agesInDays()).toEqual({ 'x.test': 1, 'y.test': 1 });
  });

  test('also if the last window was closed while the service worker was running', async () => {
    await openWindowsOverDays();
    for (const { id } of await chrome.windows.getAll()) await chrome.windows.remove(id);
    await saved();
    await restoreWindow(['x.test', 'y.test']);

    expect(await agesInDays()).toEqual({ 'x.test': 1, 'y.test': 1 });
  });

  test('also if a tab was moved to another window before', async () => {
    await openWindowsOverDays();
    const [first, second] = await chrome.windows.getAll({ populate: true });
    await chrome.tabs.move(first.tabs[0].id, { windowId: second.id, index: -1 });
    await saved();
    await restartAndRestore([['x.test', 'y.test', 'a.test']]);

    expect(await agesInDays()).toEqual({ 'x.test': 1, 'y.test': 1, 'a.test': 3 });
  });

  test('two tabs with the same page keep their own age', async () => {
    const { id: windowId } = openWindow(['same.test']);
    await startWorker();
    now += DAY;
    await chrome.tabs.create({ windowId, url: 'https://same.test' });
    await saved();
    await restartAndRestore([['same.test', 'same.test']]);

    const tabs = await chrome.tabs.query({});
    expect(await Promise.all(tabs.map(tab => ageOf(tab.id)))).toEqual([DAY, 0]);
  });

  test.each([
    ['one by one', [['a.test'], ['x.test']]],
    ['as the same windows as in the last session', [['a.test', 'b.test', 'c.test'], ['x.test', 'y.test']]]
  ])('start pages are new, also if they open %s', async (_, windows) => {
    await openWindowsOverDays();
    now += MINUTE;
    await restartChrome(() => windows.forEach(urls => openWindow(urls, { lastAccessed: now })));

    expect(Object.values(await agesInDays()).every(age => age === 0)).toBe(true);
    now += DAY;
    await saved();
    await startWorker();
    expect(await agesInDays()).toMatchObject({ 'a.test': 1, 'x.test': 1 });
  });

  test('waits for the first window', async () => {
    await openWindowsOverDays();
    await restartAndRestore([]);
    await saved();
    await restoreWindow(['a.test', 'b.test', 'c.test']);

    expect(await agesInDays()).toEqual({ 'a.test': 3, 'b.test': 2, 'c.test': 1 });
  });
});

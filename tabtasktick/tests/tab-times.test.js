/**
 * When a tab was opened, and when it was last in use: also after the service worker has stopped and after a restart of Chrome.
 * Runs the real service on an in-memory browser. tests/e2e/tab-age.spec.js checks it in Chrome.
 */

import { jest } from '@jest/globals';
import { createFakeBrowser } from './utils/fake-browser.js';
import { getLastUse } from '../services/utils/lastUse.js';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const START = Date.parse('2030-01-01T12:00:00Z');
const SAVE_DELAY = 50; // Longer than closing a window takes, as in the extension

let browser, TabTimes, now;

beforeEach(async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  now = START;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  browser = createFakeBrowser();
  globalThis.chrome = browser.chrome;
});

afterEach(async () => {
  await stopWorker();
  jest.restoreAllMocks();
});

/** Ends what is going on in the service worker, so that it does not go on in the next one */
async function stopWorker() {
  browser.removeListeners();
  await settled();
  TabTimes?.reset();
}

/** Starts the service like a new service worker: nothing in memory, storage as it was left */
async function startWorker() {
  await stopWorker();
  jest.resetModules();
  TabTimes = await import('../services/execution/TabTimeService.js');
  await TabTimes.initialize({ saveDelayMs: SAVE_DELAY });
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Waits until the browser has answered everything that was asked, however busy the computer is */
async function settled() {
  for (let i = 0; i < 10; i++) await wait(0);
}

async function saved() {
  await wait(SAVE_DELAY * 2);
  await settled();
}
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
  await stopWorker();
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

describe('when a tab was last in use', () => {
  const HOUR = 60 * MINUTE;
  const activate = id => chrome.tabs.update(id, { active: true });

  /** How long each tab has not been in use, in hours, by address */
  async function unusedHours() {
    const tabs = await TabTimes.addTabTimes(await chrome.tabs.query({}));
    return Object.fromEntries(tabs.map(tab => [tab.url.replace('https://', ''), (now - getLastUse(tab)) / HOUR]));
  }

  /** A window whose tab "read" was in use for three hours, and was left for "next" an hour ago */
  async function readForHours() {
    const { id: windowId, tabIds: [read, next, other] } = openWindow(['read.test', 'next.test', 'other.test'], { lastAccessed: now });
    await activate(read);
    await startWorker();
    now += 3 * HOUR;
    await activate(next);
    await saved();
    now += HOUR;
    return { windowId, read, next, other };
  }

  test('counts from when it was left, not from when the user switched to it', async () => {
    await readForHours();
    expect(await unusedHours()).toEqual({ 'read.test': 1, 'next.test': 0, 'other.test': 4 });
  });

  test('also if the switch is what starts the service worker', async () => {
    const { tabIds: [read, next] } = openWindow(['read.test', 'next.test']);
    await activate(read);
    await startWorker();
    await saved();
    await stopWorker();
    now += 3 * HOUR;
    await activate(next);
    await startWorker();
    await saved();
    now += HOUR;

    expect(await unusedHours()).toEqual({ 'read.test': 1, 'next.test': 0 });
    await startWorker();
    expect(await unusedHours()).toEqual({ 'read.test': 1, 'next.test': 0 });
  });

  test('a tab is in use as long as it is the active one of its window', async () => {
    const { read } = await readForHours();
    const { tabIds: [elsewhere] } = openWindow(['elsewhere.test']);
    await activate(elsewhere);
    now += 5 * HOUR;
    expect(await unusedHours()).toMatchObject({ 'read.test': 6, 'next.test': 0, 'elsewhere.test': 0 });

    await activate(read);
    expect(await unusedHours()).toMatchObject({ 'read.test': 0, 'next.test': 0 });
  });

  test('a suspended tab keeps it under its new ID', async () => {
    const { read } = await readForHours();
    await chrome.tabs.discard(read);
    await saved();
    expect(await unusedHours()).toMatchObject({ 'read.test': 1 });
    await startWorker();
    expect(await unusedHours()).toMatchObject({ 'read.test': 1 });
  });

  test('a tab that is moved to another window, where another tab stays in front, is left', async () => {
    const { tabIds: [read] } = openWindow(['read.test']);
    await activate(read);
    const { id: target, tabIds: [front] } = openWindow(['front.test']);
    await activate(front);
    await startWorker();
    now += 3 * HOUR;
    await chrome.tabs.move(read, { windowId: target, index: -1 });
    browser.setActive(read, false);
    await saved();
    now += HOUR;

    expect(await unusedHours()).toEqual({ 'read.test': 1, 'front.test': 0 });
  });

  test('is still known after a restart of Chrome', async () => {
    await readForHours();
    await restartChrome(async () => {
      // Chrome restores the time at which the user switched to each tab
      const { tabIds: [read, next, other] } = openWindow(['read.test', 'next.test', 'other.test']);
      for (const id of [read, other]) await chrome.tabs.update(id, { lastAccessed: START });
      await chrome.tabs.update(next, { active: true, lastAccessed: START + 3 * HOUR });
    });
    expect(await unusedHours()).toEqual({ 'read.test': 1, 'next.test': 0, 'other.test': 4 });
  });

  test('a page of the extension knows it as well, and always reads the current state', async () => {
    const { read, next } = await readForHours();
    jest.resetModules();
    const onPage = await import('../services/execution/TabTimeService.js'); // Never initialized
    const unusedOnPage = async id => {
      const [tab] = await onPage.addTabTimes([await chrome.tabs.get(id)]);
      return (now - getLastUse(tab)) / HOUR;
    };
    expect([await unusedOnPage(read), await unusedOnPage(next)]).toEqual([1, 0]);

    await activate(read);
    expect([await unusedOnPage(read), await unusedOnPage(next)]).toEqual([0, 0]); // Not even stored yet
    await saved();
    now += HOUR;
    expect([await unusedOnPage(read), await unusedOnPage(next)]).toEqual([0, 1]);
  });

  test('without a record, Chrome\'s own time counts', async () => {
    const { tabIds: [id] } = openWindow(['a.test']);
    await chrome.tabs.update(id, { lastAccessed: START - DAY });
    await startWorker();
    expect(await unusedHours()).toEqual({ 'a.test': 24 });
  });

  test('filters for old tabs leave a tab alone that was left just now', async () => {
    const { tabIds: [read, next, unused] } = openWindow(['read.test', 'next.test', 'unused.test'], { lastAccessed: now });
    await activate(read);
    await startWorker();
    const { selectTabs, CommonFilters } = await import('../services/selection/selectTabs.js');
    now += 8 * DAY;
    await activate(next);
    await saved();

    const inactive = await selectTabs({ active: false, minAge: 7 * DAY });
    expect(inactive.map(tab => tab.id)).toEqual([unused]);
    expect((await selectTabs(CommonFilters.stale(7))).map(tab => tab.id)).toEqual([unused]);
  });
});

describe('since when a tab is silent', () => {
  /** How long each tab has been silent, in minutes, by address */
  async function silentMinutes() {
    const tabs = await TabTimes.addTabTimes(await chrome.tabs.query({}));
    return Object.fromEntries(tabs.map(tab => [tab.url.replace('https://', ''), (now - tab.quietSince) / MINUTE]));
  }

  test('counts from when it was opened, or last played sound', async () => {
    const { tabIds: [call] } = openWindow(['call.test', 'quiet.test']);
    await startWorker();
    now += 60 * MINUTE;
    await chrome.tabs.update(call, { audible: true });
    now += 30 * MINUTE;
    await chrome.tabs.update(call, { audible: false });
    now += 10 * MINUTE;

    expect(await silentMinutes()).toEqual({ 'call.test': 10, 'quiet.test': 100 });
    await saved();
    await startWorker();
    expect(await silentMinutes()).toEqual({ 'call.test': 10, 'quiet.test': 100 });
  });

  test('a tab of an earlier version may have played sound until now', async () => {
    const { tabIds: [id] } = openWindow(['a.test']);
    await startWorker();
    await saved();
    browser.storage.tabTimes = browser.storage.tabTimes.map(({ quietSince, ...time }) => time);
    now += DAY;
    await startWorker();

    expect(await silentMinutes()).toEqual({ 'a.test': 0 });
    expect(await ageOf(id)).toBe(DAY);
    await saved();
    now += 5 * MINUTE;
    await startWorker();
    expect(await silentMinutes()).toEqual({ 'a.test': 5 });
  });

  test('the pauses of a conversation are not stored one by one', async () => {
    const { tabIds: [id] } = openWindow(['call.test']);
    await startWorker();
    await saved();
    const set = jest.spyOn(chrome.storage.local, 'set');

    for (let second = 0; second < 50; second++) {
      now += 1000;
      await chrome.tabs.update(id, { audible: second % 2 === 0 });
      if (second % 10 === 0) await saved();
    }
    await saved();

    expect(set.mock.calls.length).toBeLessThanOrEqual(2);
  });
});

describe('how long a tab has played', () => {
  const SECOND = 1000;

  /** How long each tab has played, in seconds, by address */
  async function playedSeconds() {
    const tabs = await TabTimes.addTabTimes(await chrome.tabs.query({}));
    return Object.fromEntries(tabs.map(tab => [tab.url.replace('https://', ''), tab.playedFor / SECOND]));
  }

  async function play(id, ms) {
    await chrome.tabs.update(id, { audible: true });
    now += ms;
    await chrome.tabs.update(id, { audible: false });
    now += SECOND;
  }

  const soundSaved = () => wait(SAVE_DELAY * 11).then(settled);

  test('adds up, without short sounds', async () => {
    const { tabIds: [video, chat] } = openWindow(['video.test/1', 'chat.test', 'quiet.test']);
    await startWorker();
    await play(video, 5 * MINUTE);
    await play(video, 9 * SECOND);
    await play(video, 10 * SECOND);
    for (let i = 0; i < 50; i++) await play(chat, 3 * SECOND);
    expect(await playedSeconds()).toEqual({ 'video.test/1': 310, 'chat.test': 0, 'quiet.test': 0 });

    await chrome.tabs.update(video, { audible: true });
    now += 5 * SECOND;
    expect(await playedSeconds()).toMatchObject({ 'video.test/1': 310 });
    now += 15 * SECOND;
    expect(await playedSeconds()).toMatchObject({ 'video.test/1': 330 }); // It is still playing
  });

  test('also if the service worker stops while it plays', async () => {
    const { tabIds: [id] } = openWindow(['video.test']);
    await startWorker();
    await chrome.tabs.update(id, { audible: true });
    await soundSaved();
    await stopWorker();
    now += 20 * MINUTE;
    await chrome.tabs.update(id, { audible: false }); // Starts the service worker again
    await startWorker();
    now += 5 * MINUTE;

    expect(await playedSeconds()).toEqual({ 'video.test': 20 * 60 });
    const [{ quietSince }] = await TabTimes.addTabTimes(await chrome.tabs.query({}));
    expect(now - quietSince).toBe(5 * MINUTE);
    await saved();
    await startWorker();
    expect(await playedSeconds()).toEqual({ 'video.test': 20 * 60 });
  });

  test('after a restart of Chrome in the middle of a video, at least what is known', async () => {
    const urls = ['video.test', 'a.test', 'b.test'];
    const { id: windowId, tabIds: [id] } = openWindow(urls);
    await startWorker();
    await chrome.tabs.update(id, { audible: true });
    now += 3 * MINUTE;
    await chrome.tabs.create({ windowId, url: 'https://c.test' }); // Everything is stored now
    await saved();
    now += 8 * 60 * MINUTE; // Chrome is closed, and nobody knows when that was
    await restartChrome(() => restoreWindow([...urls, 'c.test'], now - 8 * 60 * MINUTE - 2 * MINUTE));

    expect(await playedSeconds()).toMatchObject({ 'video.test': 3 * 60, 'a.test': 0 });
    const tabs = await TabTimes.addTabTimes(await chrome.tabs.query({}));
    expect(now - tabs.find(tab => tab.url.endsWith('video.test')).quietSince).toBe(0);
  });

  test('starts over on another website, but not with the next video', async () => {
    const { tabIds: [id] } = openWindow(['www.video.test/1']);
    await startWorker();
    await play(id, 2 * MINUTE);
    await chrome.tabs.update(id, { url: 'https://www.video.test/2' });
    await play(id, MINUTE);
    expect(await playedSeconds()).toEqual({ 'www.video.test/2': 180 });

    await chrome.tabs.update(id, { audible: true });
    now += MINUTE;
    await chrome.tabs.update(id, { url: 'https://docs.test/' });
    now += 2 * SECOND;
    await chrome.tabs.update(id, { audible: false }); // Chrome notices a little later
    expect(await playedSeconds()).toEqual({ 'docs.test/': 0 });
  });

  test('also if going there starts the service worker', async () => {
    const { tabIds: [id] } = openWindow(['video.test']);
    await startWorker();
    await play(id, 2 * MINUTE);
    await soundSaved();
    await stopWorker();
    await chrome.tabs.update(id, { url: 'https://docs.test/' });
    await startWorker();
    expect(await playedSeconds()).toEqual({ 'docs.test/': 0 });
  });

  test('the websites of private tabs are not stored', async () => {
    const { tabIds: [id] } = openWindow(['secret.test'], { incognito: true });
    await startWorker();
    await play(id, 2 * MINUTE);
    await soundSaved();
    expect(browser.storage.tabTimes).toMatchObject([{ played: 2 * MINUTE }]);
    expect(JSON.stringify(browser.storage)).not.toContain('secret');
  });
});

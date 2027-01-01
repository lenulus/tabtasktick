/**
 * What is counted as opened and closed. tests/e2e/tab-events.spec.js checks it in Chrome.
 */

import { jest } from '@jest/globals';
import { createFakeBrowser } from './utils/fake-browser.js';

let browser, History;

beforeEach(async () => {
  browser = createFakeBrowser();
  globalThis.chrome = browser.chrome;
  jest.resetModules();
  History = await import('../services/execution/TabHistoryService.js');
});

afterEach(() => jest.restoreAllMocks());

const readActions = () => (browser.storage.tabHistory ?? []).map(({ action }) => action);

test('tabs that are opened and closed at the same moment are all counted', async () => {
  await Promise.all([
    ...Array.from({ length: 50 }, () => History.addToHistory('opened')),
    ...Array.from({ length: 30 }, () => History.addToHistory('closed'))
  ]);
  expect(readActions().filter(action => action === 'opened')).toHaveLength(50);
  expect(readActions().filter(action => action === 'closed')).toHaveLength(30);
});

test('many at once are stored together, each with its own time', async () => {
  const set = jest.spyOn(chrome.storage.local, 'set');
  const now = jest.spyOn(Date, 'now');
  const start = new Date(2030, 4, 17).getTime();
  await Promise.all(Array.from({ length: 200 }, (_, i) => {
    now.mockReturnValue(start + i);
    return History.addToHistory('closed');
  }));
  expect(browser.storage.tabHistory.map(({ timestamp }) => timestamp - start)).toEqual(Array.from({ length: 200 }, (_, i) => i));
  expect(set.mock.calls.length).toBeLessThan(5);
});

test('each call resolves when its own entry is stored', async () => {
  const first = History.addToHistory('opened');
  const second = History.addToHistory('closed');
  await first;
  await second;
  expect(readActions()).toEqual(['opened', 'closed']);
});

test('what is older than 30 days is removed', async () => {
  const DAY = 24 * 60 * 60 * 1000;
  browser.storage = { tabHistory: [
    { action: 'opened', timestamp: Date.now() - 31 * DAY },
    { action: 'closed', timestamp: Date.now() - 29 * DAY }
  ] };
  await History.addToHistory('opened');
  expect(readActions()).toEqual(['closed', 'opened']);
});

test('a failure is reported, and the next one is stored', async () => {
  jest.spyOn(chrome.storage.local, 'set').mockRejectedValueOnce(new Error('Disk is full'));
  await expect(History.addToHistory('opened')).rejects.toThrow('Disk is full');
  await History.addToHistory('closed');
  expect(readActions()).toEqual(['closed']);
});

test('tabs that Chrome restores are not opened today', async () => {
  // As chrome.tabs.onCreated reports them at the start of Chrome, and as it reports new ones
  await History.addOpenedTab({ id: 1, url: 'https://a.test/', status: 'unloaded' });
  expect(readActions()).toEqual([]);
  await History.addOpenedTab({ id: 2, url: '', pendingUrl: 'https://a.test/', status: 'loading' });
  await History.addOpenedTab({ id: 3, url: '', status: 'complete' }); // From a link with target="_blank"
  expect(readActions()).toEqual(['opened', 'opened']);
});

test('tabs of a window that is closed count, but not those of the last one: Chrome is quit', async () => {
  const first = browser.openWindow(['https://a.test/', 'https://b.test/']);
  const last = browser.openWindow(['https://c.test/']);
  const closing = ({ id }) => History.addClosedTab({ windowId: id, isWindowClosing: true });

  await Promise.all([closing(first), closing(first)]);
  expect(readActions()).toEqual(['closed', 'closed']);
  await chrome.windows.remove(first.id);

  await History.addClosedTab({ windowId: last.id, isWindowClosing: false }); // One tab of it, by hand
  expect(readActions()).toHaveLength(3);
  await closing(last);
  expect(readActions()).toHaveLength(3);
  await chrome.windows.remove(last.id); // Chrome may not list it any more when it reports the tabs
  await closing(last);
  expect(readActions()).toHaveLength(3);
});

/**
 * Opening saved tabs in a window. Backups, collections and snoozed windows all use this.
 */

import { jest } from '@jest/globals';
import { createWindowWithTabsAndGroups, createBrowserWindow, isSystemTab } from '../services/utils/windowCreation.js';
import { createFakeBrowser, urls } from './utils/fake-browser.js';

let browser;

beforeEach(() => {
  browser = createFakeBrowser();
  globalThis.chrome = browser.chrome;
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => console.warn.mockRestore());

const work = { groupKey: 'work', groupInfo: { name: 'Work', color: 'blue', collapsed: true } };

test('a new window has the tabs and groups, and no blank tab', async () => {
  const [one, two, three] = urls('a', 3);
  const result = await createWindowWithTabsAndGroups({
    tabs: [{ url: one, ...work }, { url: two, ...work }, { url: three, metadata: { id: 'saved' } }]
  });

  expect(browser.view()).toEqual([
    { id: result.windowId, state: 'normal', urls: [one, two, three], groups: [{ title: 'Work', color: 'blue', size: 2 }] }
  ]);
  expect((await chrome.tabGroups.get(result.groups.get('work'))).collapsed).toBe(true);
  expect(result.stats).toEqual({ tabsCreated: 3, tabsSkipped: 0, tabsFailed: 0, groupsCreated: 1, warnings: [] });
  expect(result.tabs[2]).toEqual({ chromeTabId: expect.any(Number), url: three, groupId: null, metadata: { id: 'saved' } });
});

test('more tabs than fit in a batch keep their order and stay in one group', async () => {
  const addresses = urls('a', 25);
  const tabs = addresses.map((url, position) => ({ url, metadata: { position }, ...work })).reverse();
  await createWindowWithTabsAndGroups({ tabs });
  expect(browser.view()).toMatchObject([{ urls: addresses, groups: [{ size: 25 }] }]);
});

test('an existing window keeps its tabs', async () => {
  const { id } = browser.openWindow(['https://b.test/']);
  await createWindowWithTabsAndGroups({ tabs: [{ url: 'https://a.test/' }], createNewWindow: false, windowId: id });
  expect(browser.view()).toMatchObject([{ id, urls: ['https://b.test/', 'https://a.test/'] }]);
});

test('tabs that cannot be opened are reported with what they were saved as', async () => {
  browser.unopenableUrls.add('https://bad.test/');
  const { stats, failedTabs } = await createWindowWithTabsAndGroups({
    tabs: [{ url: 'https://a.test/' }, { url: 'https://bad.test/', metadata: { id: 7 } }]
  });
  expect(stats).toMatchObject({ tabsCreated: 1, tabsFailed: 1 });
  expect(failedTabs).toEqual([{ url: 'https://bad.test/', metadata: { id: 7 }, error: expect.any(String) }]);
});

test('no empty window stays behind if none of the tabs can be opened', async () => {
  browser.unopenableUrls.add('https://bad.test/');
  await expect(createWindowWithTabsAndGroups({ tabs: [{ url: 'https://bad.test/' }] })).rejects.toThrow('None of the tabs');
  expect(browser.view()).toEqual([]);
});

describe('browser pages', () => {
  const tabs = [{ url: 'chrome://extensions' }, { url: 'https://a.test/' }];

  test('are skipped', async () => {
    const { stats } = await createWindowWithTabsAndGroups({ tabs });
    expect(stats).toMatchObject({ tabsCreated: 1, tabsSkipped: 1, warnings: ['Skipped system tab: chrome://extensions'] });
    await expect(createWindowWithTabsAndGroups({ tabs: tabs.slice(0, 1) })).rejects.toThrow('No restorable tabs');
  });

  test('are opened if asked for', async () => {
    await createWindowWithTabsAndGroups({ tabs, includeSystemTabs: true });
    expect(browser.view()).toMatchObject([{ urls: ['chrome://extensions', 'https://a.test/'] }]);
  });

  test.each([
    ['chrome://settings', true], ['about:blank', true], ['view-source:https://a.test', true],
    ['https://a.test/chrome://', false], ['file:///a.txt', false], ['', false], [undefined, false]
  ])('%s: %s', (url, expected) => expect(isSystemTab(url)).toBe(expected));
});

test.each([
  ['no tabs', { tabs: [] }, 'cannot be empty'],
  ['no window', { tabs: [{ url: 'https://a.test/' }], createNewWindow: false }, 'windowId is required'],
  ['a window that is gone', { tabs: [{ url: 'https://a.test/' }], createNewWindow: false, windowId: 1 }, 'does not exist']
])('%s is an error', async (_, options, message) => {
  await expect(createWindowWithTabsAndGroups(options)).rejects.toThrow(message);
  expect(browser.view()).toEqual([]);
});

test.each([
  ['maximized', false], ['fullscreen', false], ['minimized', true], ['normal', true], ['something else', true]
])('a window can be %s with focused: %s', async (windowState, focused) => {
  const { id } = await createBrowserWindow({ windowState, focused });
  expect((await chrome.windows.get(id)).state).toBe(windowState === 'something else' ? 'normal' : windowState);
});

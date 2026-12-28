/**
 * Backups must bring back what they stored. These tests export from and import into a
 * stateful fake browser and assert on the windows, tabs and groups that end up open.
 */

import { jest } from '@jest/globals';
import { createFakeBrowser, urls } from './utils/fake-browser.js';

const originalChrome = global.chrome;
const EXPORT_OPTIONS = { includeRules: false, includeSnoozed: false, includeSettings: false, includeStatistics: false, includeCollections: false };

let browser;
let ExportImportService;

const backUp = () => ExportImportService.exportData(EXPORT_OPTIONS, { rules: [], settings: {} }, new Map());
const restore = (data, options = {}) => ExportImportService.importData(data, options, { rules: [], settings: {} });

beforeEach(async () => {
  ['log', 'warn', 'error'].forEach(level => jest.spyOn(console, level).mockImplementation(() => {}));
  browser = createFakeBrowser();
  global.chrome = browser.chrome;
  jest.resetModules();
  ExportImportService = await import('../services/ExportImportService.js');
});

afterEach(() => {
  global.chrome = originalChrome;
  jest.restoreAllMocks();
});

test('restores every window state and tab', async () => {
  const states = ['maximized', 'maximized', 'minimized', 'fullscreen', 'normal'];
  states.forEach((state, i) => browser.openWindow(urls(`w${i}`, i + 2), { state }));
  const data = await backUp();
  browser.closeAllWindows();

  const result = await restore(data);

  expect(result).toMatchObject({ success: true, imported: { windows: 5, tabs: 20 }, failed: { tabs: 0 } });
  expect(browser.view().map(win => [win.state, win.urls]))
    .toEqual(states.map((state, i) => [state, urls(`w${i}`, i + 2)]));
});

test('restores a large group as one group with its name and color', async () => {
  browser.openWindow(urls('a', 25), { group: { title: 'Research', color: 'red' }, grouped: 23 });
  const data = await backUp();
  browser.closeAllWindows();

  await restore(data);

  expect(browser.view()[0]).toMatchObject({
    urls: urls('a', 25),
    groups: [{ title: 'Research', color: 'red', size: 23 }]
  });
});

test('keeps groups with the same or no title separate, and untitled ones untitled', async () => {
  const { id: windowId, tabIds } = browser.openWindow(urls('a', 6));
  await browser.chrome.tabs.group({ tabIds: tabIds.slice(0, 2), createProperties: { windowId } });
  await browser.chrome.tabs.group({ tabIds: tabIds.slice(2, 5), createProperties: { windowId } });
  const data = await backUp();
  browser.closeAllWindows();

  await restore(data);

  expect(browser.view()[0].groups.map(group => [group.title, group.size])).toEqual([['', 2], ['', 3]]);
});

test('reads group names from backups made before the title field existed', async () => {
  browser.openWindow(urls('a', 2), { group: { title: 'Work' }, grouped: 1 });
  const data = await backUp();
  data.session.groups.forEach(group => { delete group.title; });
  browser.closeAllWindows();

  await restore(data);

  expect(browser.view()[0].groups[0].title).toBe('Work');
});

test('reports failure and the count when tabs cannot be opened', async () => {
  browser.openWindow(urls('a', 4));
  const data = await backUp();
  browser.closeAllWindows();
  browser.unopenableUrls.add('https://a.test/3');

  const result = await restore(data);

  expect(result).toMatchObject({ success: false, imported: { tabs: 3 }, failed: { tabs: 1 } });
  expect(result.errors[0]).toContain('https://a.test/3');
});

test('restores tabs whose window is missing from the backup', async () => {
  browser.openWindow(urls('a', 2));
  const data = await backUp();
  data.session.windows = [];
  browser.closeAllWindows();

  expect((await restore(data)).imported).toMatchObject({ windows: 1, tabs: 2 });
});

test('skips browser pages without calling it a failure', async () => {
  browser.openWindow(['chrome://settings/', 'https://a.test/1']);
  browser.openWindow(['chrome://extensions/']);
  const data = await backUp();
  browser.closeAllWindows();

  const result = await restore(data);

  expect(result).toMatchObject({ success: true, imported: { windows: 1, tabs: 1 }, errors: [] });
  expect(result.warnings).toHaveLength(2);
});

test('current-window adds each source window in turn, in order', async () => {
  browser.openWindow(urls('a', 3));
  browser.openWindow(urls('b', 3));
  const data = await backUp();
  browser.closeAllWindows();
  browser.openWindow(['https://home.test/'], { focused: true });

  const result = await restore(data, { scope: 'current-window' });

  expect(result.imported.windows).toBe(0);
  expect(browser.view().map(win => win.urls)).toEqual([['https://home.test/', ...urls('a', 3), ...urls('b', 3)]]);
});

describe('replace-all', () => {
  async function backUpThenOpenOthers() {
    browser.openWindow(urls('a', 2), { state: 'maximized' });
    browser.openWindow(urls('b', 2));
    const data = await backUp();
    browser.closeAllWindows();
    browser.openWindow(urls('open', 2), { focused: true });
    browser.openWindow(urls('other', 1));
    return data;
  }

  test('ends with exactly the windows in the backup', async () => {
    const data = await backUpThenOpenOthers();

    const result = await restore(data, { scope: 'replace-all' });

    expect(result).toMatchObject({ success: true, replacedExisting: true });
    expect(browser.view().map(win => win.urls)).toEqual([urls('a', 2), urls('b', 2)]);
  });

  test('closes nothing when the backup is not fully restored', async () => {
    const data = await backUpThenOpenOthers();
    browser.unopenableUrls.add('https://b.test/1');

    const result = await restore(data, { scope: 'replace-all' });

    expect(result).toMatchObject({ success: false, replacedExisting: false });
    expect(browser.allUrls()).toEqual(expect.arrayContaining([...urls('open', 2), ...urls('other', 1)]));
  });

  test.each([
    ['is not a backup', { nonsense: true }],
    ['has a damaged tab list', { session: { tabs: 'broken' } }],
    ['is empty', { session: { tabs: [], windows: [], groups: [] } }]
  ])('closes nothing when the file %s', async (_, data) => {
    browser.openWindow(urls('open', 2));

    const result = await restore(data, { scope: 'replace-all' });

    expect(result.replacedExisting).toBe(false);
    expect(browser.allUrls()).toEqual(urls('open', 2));
  });

  test('keeps tabs opened while the import is running', async () => {
    const data = await backUpThenOpenOthers();
    const [{ id }] = browser.view();

    const importing = restore(data, { scope: 'replace-all' });
    await new Promise(resolve => setTimeout(resolve, 5));
    await browser.chrome.tabs.create({ windowId: id, url: 'https://new.test/' });
    await importing;

    expect(browser.allUrls()).toContain('https://new.test/');
  });
});

test('imported snoozed tabs join the ones already snoozed and are scheduled', async () => {
  const SnoozeService = await import('../services/execution/SnoozeService.js');
  const { tabIds } = browser.openWindow(urls('a', 2));
  const wakeAt = Date.now() + 60 * 60 * 1000;
  await SnoozeService.snoozeTabs([tabIds[0]], wakeAt + 1000);

  const result = await restore({
    session: {},
    extensionData: { snoozedTabs: [{ id: 'old', url: 'https://b.test/1', snoozeUntil: wakeAt }, { url: '' }] }
  });

  expect(result.imported.snoozed).toBe(1);
  expect(browser.storage.snoozedTabs.map(tab => tab.url)).toEqual(['https://a.test/1', 'https://b.test/1']);
  expect(browser.alarms.get('snooze_next_wake').scheduledTime).toBe(wakeAt);
});

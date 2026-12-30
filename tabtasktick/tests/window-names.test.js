/**
 * Names of windows. Only those that the user has given are stored; the others follow what is open.
 */

import { getWindowNames, refreshWindowNames, updateWindowNames, getDefaultWindowName } from '../services/utils/WindowNameService.js';
import { exportData, importData } from '../services/ExportImportService.js';
import { createFakeBrowser } from './utils/fake-browser.js';

const { i18n } = globalThis.chrome; // Reads the English texts
let browser;

beforeEach(() => {
  browser = createFakeBrowser();
  globalThis.chrome = { ...browser.chrome, i18n };
});

const readBrowser = async () => [await chrome.windows.getAll(), await chrome.tabs.query({})];

/** What the list of windows shows: the names by the first address of each window */
async function show(changeNames = refreshWindowNames) {
  const [windows, tabs] = await readBrowser();
  const names = await changeNames(windows, tabs);
  return Object.fromEntries(windows.map(({ id }, index) => {
    const windowTabs = tabs.filter(tab => tab.windowId === id);
    return [windowTabs[0].url, names[id] ?? getDefaultWindowName(windowTabs, index + 1)];
  }));
}

const github = ['https://github.com/a', 'https://github.com/b', 'https://news.test/1'];

test('a name that nobody has given follows what is open', async () => {
  const { tabIds } = browser.openWindow(github);
  expect(await show()).toEqual({ 'https://github.com/a': 'Github Window' });

  await chrome.tabs.update(tabIds[1], { url: 'https://www.news.test/2' });
  expect(await show()).toEqual({ 'https://github.com/a': 'News Window' });

  await chrome.tabs.remove(tabIds[2]);
  expect(await show()).toEqual({ 'https://github.com/a': 'Window 1' });
  expect(browser.storage).toMatchObject({ windowNames: {}, namedWindowSignatures: {} });
});

test('only websites give their name to a window', async () => {
  browser.openWindow(['chrome-extension://jomjmhhkpbeiamnhemijhcmggcaimlcc/a.html', 'chrome-extension://jomjmhhkpbeiamnhemijhcmggcaimlcc/b.html']);
  browser.openWindow(['chrome://newtab/', 'chrome://newtab/', 'about:blank', '']);
  expect(Object.values(await show())).toEqual(['Window 1', 'Window 2']);
});

test('a name can be given, changed and removed', async () => {
  const { id } = browser.openWindow(github);
  for (const [name, shown] of [['Work', 'Work'], [' Office ', 'Office'], ['', 'Github Window'], [null, 'Github Window']]) {
    await updateWindowNames({ [id]: name });
    expect(await show()).toEqual({ 'https://github.com/a': shown });
    expect(await show()).toEqual({ 'https://github.com/a': shown }); // Also the next time
  }
});

test('a window is recognized by its websites when it has got a new ID', async () => {
  const { id } = browser.openWindow(github);
  await updateWindowNames({ [id]: 'Work' });
  await show();

  await chrome.windows.remove(id);
  browser.openWindow(['https://other.test/']);
  expect(await show()).toEqual({ 'https://other.test/': 'Window 1' }); // The name is kept until then
  browser.openWindow(github);
  expect(await show(getWindowNames)).toEqual({ 'https://other.test/': 'Window 1', 'https://github.com/a': 'Work' });
});

test('another window with the same websites does not get the name', async () => {
  const { id } = browser.openWindow(github);
  await updateWindowNames({ [id]: 'Work' });
  await show();
  browser.openWindow(['https://github.com/c', ...github.slice(1)]);

  expect(await show()).toEqual({ 'https://github.com/a': 'Work', 'https://github.com/c': 'Github Window' });
});

test('the websites of a private window are not stored', async () => {
  const { id } = browser.openWindow(github);
  const [windows, tabs] = await readBrowser();
  await updateWindowNames({ [id]: 'Secret' });

  expect(await refreshWindowNames(windows.map(win => ({ ...win, incognito: true })), tabs)).toEqual({ [id]: 'Secret' });
  expect(JSON.stringify(browser.storage)).not.toContain('github');
});

test('names that older versions made up themselves are left out', async () => {
  const [first, second, third, fourth] = [github, ['https://a.test/'], ['https://b.test/'], ['https://c.test/']]
    .map(urls => browser.openWindow(urls).id);
  await chrome.storage.local.set({
    windowNames: { [first]: 'Github Window', [second]: 'Window 7', [third]: 'Window seat' },
    windowSignatures: { 'github.com|github.com|news.test': 'Github Window', 'c.test': 'Recipes' }
  });

  expect(await show()).toEqual({
    'https://github.com/a': 'Github Window', 'https://a.test/': 'Window 2', 'https://b.test/': 'Window seat', 'https://c.test/': 'Recipes'
  });
  expect(browser.storage.windowNames).toEqual({ [third]: 'Window seat', [fourth]: 'Recipes' });
  expect(browser.storage.windowSignatures).toBeUndefined();
});

test('a backup has the names that the user has given, and brings them back', async () => {
  const { id } = browser.openWindow(github);
  browser.openWindow(['https://a.test/1', 'https://a.test/2']);
  await updateWindowNames({ [id]: 'Work' });
  await show();
  const state = { rules: [], settings: {} };
  const backup = await exportData({ format: 'json', includeCollections: false }, state);
  expect(backup.session.windows.map(({ name }) => name)).toEqual(['Work', null]);

  for (const win of await chrome.windows.getAll()) await chrome.windows.remove(win.id);
  await updateWindowNames({ [id]: null });
  await importData(backup, { scope: 'new-windows' }, state, async () => {});
  expect(await show()).toEqual({ 'https://github.com/a': 'Work', 'https://a.test/1': 'A Window' });
});

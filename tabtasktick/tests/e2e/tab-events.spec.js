/**
 * What the background makes of the events of Chrome when many tabs are opened or closed at once, or
 * when a tab is moved to another window.
 */

import { test, expect } from './fixtures/extension.js';
import { send, startWebsite, openDashboard } from './fixtures/pages.js';

let website;

test.beforeAll(async () => { website = await startWebsite(); });
test.afterAll(() => website.stop());

test.beforeEach(async ({ testPage }) => {
  await send(testPage, { action: 'clearAllData' });
});

/** Opens a window with all of these pages at once, and waits until they are loaded */
async function openWindow(page, paths) {
  const windowId = await page.evaluate(async urls => (await chrome.windows.create({ url: urls, focused: false })).id, paths.map(path => website.base + path));
  await expect.poll(() => page.evaluate(async id => (await chrome.tabs.query({ windowId: id })).filter(tab => tab.status === 'complete').length, windowId)).toBe(paths.length);
  return windowId;
}

/** Leaves only the page of the test open. Playwright needs it, and the last window must stay */
async function closeOthers(page) {
  await page.evaluate(async () => {
    const { windowId } = await chrome.tabs.getCurrent();
    for (const { id } of await chrome.windows.getAll()) if (id !== windowId) await chrome.windows.remove(id);
  });
}
test.afterEach(async ({ testPage }) => closeOthers(testPage));

/** The pages in each window, in their order */
const readWindows = (page, windowIds) => page.evaluate(([ids, base]) => Promise.all(ids.map(async id => (
  (await chrome.tabs.query({ windowId: id })).map(tab => tab.url.replace(base, ''))
))), [windowIds, website.base]);

const moveTab = (page, path, windowId) => page.evaluate(async ([url, id]) => {
  const [tab] = (await chrome.tabs.query({ url })).filter(tab => tab.windowId !== id);
  await chrome.tabs.move(tab.id, { windowId: id, index: -1 });
}, [website.base + path, windowId]);

const countEntries = (page, action) => page.evaluate(async name => (
  ((await chrome.storage.local.get('tabHistory')).tabHistory ?? []).filter(entry => entry.action === name).length
), action);

const paths = count => Array.from({ length: count }, (_, i) => `/${i}`);

test('every tab counts when many are opened or closed at once', async ({ testPage, context, extensionId }) => {
  const windowId = await openWindow(testPage, paths(20));
  await expect.poll(() => countEntries(testPage, 'opened')).toBe(20);
  const dashboard = await openDashboard(context, extensionId, 'overview');
  await expect(dashboard.locator('#statTabsChange')).toHaveText('21 opened today'); // With the dashboard itself
  await dashboard.close();
  await expect.poll(() => countEntries(testPage, 'closed')).toBe(1);

  await testPage.evaluate(id => chrome.windows.remove(id), windowId);
  await expect.poll(() => countEntries(testPage, 'closed')).toBe(21);
  await testPage.waitForTimeout(500);
  expect([await countEntries(testPage, 'opened'), await countEntries(testPage, 'closed')]).toEqual([21, 21]);
});

test('moving or suspending a tab neither opens nor closes one', async ({ testPage }) => {
  const first = await openWindow(testPage, ['/a', '/b']);
  const second = await openWindow(testPage, ['/c']);
  await expect.poll(() => countEntries(testPage, 'opened')).toBe(3);
  await moveTab(testPage, '/b', second);
  await testPage.evaluate(async url => chrome.tabs.discard((await chrome.tabs.query({ url }))[0].id), `${website.base}/b`);
  await testPage.waitForTimeout(1000);
  expect(await readWindows(testPage, [first, second])).toEqual([['/a'], ['/c', '/b']]);
  expect([await countEntries(testPage, 'opened'), await countEntries(testPage, 'closed')]).toEqual([3, 0]);
});

test('a copy that is moved into the window of the other one is a duplicate there', async ({ testPage }) => {
  const first = await openWindow(testPage, ['/x', '/same']);
  const second = await openWindow(testPage, ['/y', '/same']);
  await send(testPage, { action: 'addRule', rule: {
    id: 'copies', name: 'Close duplicates in the same window', enabled: true,
    when: { all: [{ subject: 'duplicate', operator: 'is', value: true }] },
    then: [{ type: 'close-duplicates', keep: 'newest', scope: 'per-window' }], trigger: { type: 'immediate' }
  } });
  await testPage.waitForTimeout(3000);
  expect(await readWindows(testPage, [first, second])).toEqual([['/x', '/same'], ['/y', '/same']]);

  await moveTab(testPage, '/same', first);
  await expect.poll(() => readWindows(testPage, [first, second])).toEqual([['/x', '/same'], ['/y']]);
});

test('two rules that want the same tab in different windows do not take turns forever', async ({ testPage }) => {
  const first = await openWindow(testPage, ['/a']);
  const second = await openWindow(testPage, ['/b']);
  const other = await openWindow(testPage, ['/c', '/wanted']);
  const getMoveRule = (id, windowId) => ({
    id, name: id, enabled: true, when: { all: [{ subject: 'url', operator: 'equals', value: `${website.base}/wanted` }] },
    then: [{ type: 'move_to_window', window_id: String(windowId) }], trigger: { type: 'immediate', debounce: true, debounceDuration: 0.2 }
  });
  await send(testPage, { action: 'addRule', rule: getMoveRule('first', first) });
  await send(testPage, { action: 'addRule', rule: getMoveRule('second', second) });
  await testPage.evaluate(() => {
    window.moves = 0;
    chrome.tabs.onAttached.addListener(() => { window.moves++; });
  });

  const spare = await openWindow(testPage, ['/d']);
  await moveTab(testPage, '/wanted', spare); // By hand
  await expect.poll(() => readWindows(testPage, [second])).toEqual([['/b', '/wanted']]);
  await testPage.waitForTimeout(1500);
  const moves = await testPage.evaluate(() => window.moves);
  expect(moves).toBeGreaterThanOrEqual(3); // By hand, and then by each of the rules
  await testPage.waitForTimeout(2500);
  expect(await testPage.evaluate(() => window.moves)).toBe(moves);
  expect(await readWindows(testPage, [first, second, other, spare])).toEqual([['/a'], ['/b', '/wanted'], ['/c'], ['/d']]);
});

test('a tab that is moved between two saved windows is in the collection of its new window', async ({ testPage }) => {
  const windowIds = [await openWindow(testPage, ['/a1', '/a2', '/a3']), await openWindow(testPage, ['/b1', '/b2'])];
  const ids = [];
  for (const windowId of windowIds) {
    const { collection } = await send(testPage, { action: 'captureWindow', windowId, metadata: { name: `Window ${windowId}` } });
    ids.push(collection.id);
  }
  const readSaved = async () => {
    const saved = [];
    for (const id of ids) {
      const { collection } = await send(testPage, { action: 'getCompleteCollection', id });
      const tabs = [...collection.folders.flatMap(folder => folder.tabs), ...(collection.ungroupedTabs ?? [])];
      saved.push(tabs.map(tab => tab.url.replace(website.base, '')).sort());
    }
    return saved;
  };
  expect(await readSaved()).toEqual([['/a1', '/a2', '/a3'], ['/b1', '/b2']]);

  // In both directions, as either collection may be the first to be saved
  await moveTab(testPage, '/a2', windowIds[1]);
  await expect.poll(readSaved, { timeout: 10000 }).toEqual([['/a1', '/a3'], ['/a2', '/b1', '/b2']]);
  await moveTab(testPage, '/b1', windowIds[0]);
  await expect.poll(readSaved, { timeout: 10000 }).toEqual([['/a1', '/a3', '/b1'], ['/a2', '/b2']]);
  await moveTab(testPage, '/a3', windowIds[1]);
  await moveTab(testPage, '/b2', windowIds[0]);
  await expect.poll(readSaved, { timeout: 10000 }).toEqual([['/a1', '/b1', '/b2'], ['/a2', '/a3']]);
  await testPage.waitForTimeout(3000);
  expect(await readSaved()).toEqual([['/a1', '/b1', '/b2'], ['/a2', '/a3']]);
});

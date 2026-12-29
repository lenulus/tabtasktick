/**
 * Saved collections keep what the user saved. The rules are covered in detail in
 * tests/saved-collections.test.js; this checks them with real windows, tabs and service worker
 * restarts, and through the pages that the user works with.
 */

import http from 'http';
import { test, expect } from './fixtures/extension.js';
import { openDashboard, stopWorker } from './fixtures/pages.js';

const SYNC_DELAY_MS = 200; // Instead of 2000, how soon changes are saved

let server;
let base;

test.beforeAll(async () => {
  server = http.createServer((request, response) => {
    response.setHeader('content-type', 'text/html');
    const script = request.url.startsWith('/busy') ? 'let n = 0; setInterval(() => { document.title = `(${n++}) busy`; }, 30)' : '';
    response.end(`<title>${request.url}</title><script>${script}</script>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(() => {
  server.closeAllConnections();
  server.close();
});

async function send(page, message) {
  const response = await page.evaluate(m => chrome.runtime.sendMessage(m), message);
  expect(response.error).toBeUndefined();
  return response;
}

/** Opens a window with the given pages, and waits until they have loaded */
async function openWindow(page, paths) {
  const windowId = await page.evaluate(async urls => (await chrome.windows.create({ url: urls, focused: false })).id, paths.map(path => base + path));
  await expect.poll(async () => (await tabsIn(page, windowId)).every(tab => tab.status === 'complete')).toBe(true);
  return windowId;
}

const tabsIn = (page, windowId) => page.evaluate(id => chrome.tabs.query({ windowId: id }), windowId);
const closeWindow = (page, windowId) => page.evaluate(id => chrome.windows.remove(id), windowId);

/** Number of windows that show test pages */
const countWindows = page => page.evaluate(async prefix => {
  const tabs = await chrome.tabs.query({});
  return new Set(tabs.filter(tab => (tab.url || tab.pendingUrl).startsWith(prefix)).map(tab => tab.windowId)).size;
}, base);

async function saveWindow(page, windowId, name, settings = {}) {
  const { collection } = await send(page, { action: 'captureWindow', windowId, metadata: { name } });
  await send(page, { action: 'updateCollectionSettings', collectionId: collection.id, settings: { syncDebounceMs: SYNC_DELAY_MS, ...settings } });
  return collection.id;
}

const read = async (page, id) => (await send(page, { action: 'getCompleteCollection', id })).collection;

/** Paths of the pages that a collection holds, in order */
async function savedPaths(page, id) {
  const { tabs } = await read(page, id);
  return tabs.sort((a, b) => a.position - b.position).map(tab => tab.url.replace(base, ''));
}

async function addNotes(page, id) {
  for (const tab of (await read(page, id)).tabs) {
    await send(page, { action: 'updateTab', tabId: tab.id, updates: { note: `about ${tab.url}` } });
  }
}

const countNotes = async (page, id) => (await read(page, id)).tabs.filter(tab => tab.note).length;

/** Leaves time for a change that must not be saved to be saved after all */
const waitForSync = page => page.waitForTimeout(SYNC_DELAY_MS + 800);

test.describe('Saved collections', () => {
  test.afterEach(async ({ page, extensionId }) => {
    await page.goto(`chrome-extension://${extensionId}/options/options.html`);
    await page.evaluate(async prefix => {
      const tabs = await chrome.tabs.query({});
      await chrome.tabs.remove(tabs.filter(tab => (tab.url || tab.pendingUrl).startsWith(prefix)).map(tab => tab.id));
    }, base);
    for (const { id } of (await send(page, { action: 'getCollections' })).collections) {
      await send(page, { action: 'deleteCollection', id });
    }
  });

  test('a collection with tracking turned off does not change', async ({ testPage }) => {
    const windowId = await openWindow(testPage, ['/a', '/b', '/c', '/d']);
    const id = await saveWindow(testPage, windowId, 'Fixed', { trackingEnabled: false });
    const [first, second] = await tabsIn(testPage, windowId);

    await testPage.evaluate(tabId => chrome.tabs.remove(tabId), first.id);
    await waitForSync(testPage);
    expect(await savedPaths(testPage, id)).toEqual(['/a', '/b', '/c', '/d']);

    await stopWorker(testPage);
    await testPage.evaluate(tabId => chrome.tabs.remove(tabId), second.id);
    await testPage.waitForTimeout(3000); // The usual delay, in case the setting is not known
    expect(await savedPaths(testPage, id)).toEqual(['/a', '/b', '/c', '/d']);
  });

  test('a collection follows its window, and one that was closed is left alone', async ({ testPage }) => {
    const firstWindow = await openWindow(testPage, ['/a1', '/a2']);
    const secondWindow = await openWindow(testPage, ['/b1']);
    const first = await saveWindow(testPage, firstWindow, 'First');
    const second = await saveWindow(testPage, secondWindow, 'Second');
    const moved = (await tabsIn(testPage, firstWindow)).map(tab => tab.id);

    // Moving all tabs away closes the first window
    await testPage.evaluate(([tabIds, windowId]) => chrome.tabs.move(tabIds, { windowId, index: -1 }), [moved, secondWindow]);
    await expect.poll(() => savedPaths(testPage, second)).toEqual(['/b1', '/a1', '/a2']);

    await testPage.evaluate(([tabId, url]) => chrome.tabs.update(tabId, { url }), [moved[0], `${base}/browsed`]);
    await testPage.evaluate(tabId => chrome.tabs.remove(tabId), moved[1]);
    await expect.poll(() => savedPaths(testPage, second)).toEqual(['/b1', '/browsed']);
    expect(await savedPaths(testPage, first)).toEqual(['/a1', '/a2']);
    expect((await read(testPage, first)).isActive).toBe(false);
  });

  test('clicking Open twice in the side panel opens one window and keeps the notes', async ({ testPage, page, extensionId }) => {
    const paths = Array.from({ length: 12 }, (_, i) => `/${i}`);
    const windowId = await openWindow(testPage, paths);
    const id = await saveWindow(testPage, windowId, 'Notes');
    await addNotes(testPage, id);
    await closeWindow(testPage, windowId);
    await expect.poll(async () => (await read(testPage, id)).isActive).toBe(false);

    await page.goto(`chrome-extension://${extensionId}/sidepanel/panel.html`);
    await page.locator('.action-open').first().waitFor();
    await page.evaluate(() => {
      const button = document.querySelector('.action-open');
      button.click();
      button.click();
    });
    await expect.poll(async () => (await read(testPage, id)).isActive).toBe(true);
    await waitForSync(testPage);

    expect(await countWindows(testPage)).toBe(1);
    expect(await savedPaths(testPage, id)).toEqual(paths);
    expect(await countNotes(testPage, id)).toBe(12);
  });

  for (const [place, button] of [
    ['list of the side panel', '.action-close'],
    ['details in the side panel', '[data-action="close-window"]'],
    ['dashboard', '.collection-card [data-action="close"]']
  ]) {
    test(`Close in the ${place} also keeps a tab that was opened a moment ago`, async ({ testPage, context, page, extensionId }) => {
      const windowId = await openWindow(testPage, ['/a', '/b']);
      const id = await saveWindow(testPage, windowId, 'Work', { syncDebounceMs: 5000 });
      const panel = place === 'dashboard' ? await openDashboard(context, extensionId, 'collections') : page;
      if (panel === page) await page.goto(`chrome-extension://${extensionId}/sidepanel/panel.html`);
      if (place.startsWith('details')) await panel.locator('.action-view-details').click();
      const closeButton = panel.locator(button);
      await closeButton.waitFor();
      panel.once('dialog', dialog => dialog.accept());

      await testPage.evaluate(([windowId, url]) => chrome.tabs.create({ windowId, url }), [windowId, `${base}/new`]);
      await closeButton.click();

      await expect.poll(async () => (await read(testPage, id)).isActive).toBe(false);
      expect(await savedPaths(testPage, id)).toEqual(['/a', '/b', '/new']);
      if (panel !== page) await panel.close();
    });
  }

  test('a window of pages that keep changing their titles is saved once', async ({ testPage }) => {
    const paths = Array.from({ length: 30 }, (_, i) => `/busy${i}`);
    const windowId = await openWindow(testPage, paths);
    const id = await saveWindow(testPage, windowId, 'Busy');
    await waitForSync(testPage);
    expect(await savedPaths(testPage, id)).toEqual(paths);

    // And they do not hold up what changes otherwise
    await testPage.evaluate(([windowId, url]) => chrome.tabs.create({ windowId, url, active: false }), [windowId, `${base}/new`]);
    await expect.poll(() => savedPaths(testPage, id)).toEqual([...paths, '/new']);
  });

  test('a tab that was suspended keeps its note when it is used again', async ({ testPage }) => {
    const windowId = await openWindow(testPage, ['/a', '/b']);
    const id = await saveWindow(testPage, windowId, 'Notes');
    await addNotes(testPage, id);

    const [, second] = await tabsIn(testPage, windowId);
    const suspended = await testPage.evaluate(tabId => chrome.tabs.discard(tabId), second.id);
    await waitForSync(testPage);
    await testPage.evaluate(([tabId, url]) => chrome.tabs.update(tabId, { url }), [suspended.id, `${base}/b2`]);
    await expect.poll(() => savedPaths(testPage, id)).toEqual(['/a', '/b2']);
    expect(await countNotes(testPage, id)).toBe(2);
  });

  test('a tab can be added to a collection that is not open', async ({ testPage, context, extensionId }) => {
    const windowId = await openWindow(testPage, ['/a']);
    const id = await saveWindow(testPage, windowId, 'Target');
    await closeWindow(testPage, windowId);
    await expect.poll(async () => (await read(testPage, id)).isActive).toBe(false);

    const query = new URLSearchParams({ tabId: '1', url: `${base}/added`, title: 'Added' });
    const selector = await context.newPage(); // Closes itself when it is done
    await selector.goto(`chrome-extension://${extensionId}/lib/modals/collection-selector.html?${query}`);
    await selector.locator('.collection-item', { hasText: 'Target' }).click();
    await expect.poll(async () => (await savedPaths(testPage, id)).sort()).toEqual(['/a', '/added']);
  });
});

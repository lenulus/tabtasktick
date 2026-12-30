/**
 * Snoozing from the pages and the right-click menu, and what bulk actions on "All Tabs" act on.
 * The rules behind it are covered in tests/SnoozeService.test.js.
 */

import { test, expect } from './fixtures/extension.js';
import { send, openDashboard, startWebsite, stopWorker } from './fixtures/pages.js';

let website, base;
test.beforeAll(async () => { website = await startWebsite(); ({ base } = website); });
test.afterAll(() => website.stop());

const openTab = (page, path) => page.evaluate(async url => {
  const tab = await chrome.tabs.create({ url, active: false });
  for (let i = 0; i < 100 && (await chrome.tabs.get(tab.id)).status !== 'complete'; i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return tab.id;
}, base + path);
const openPaths = page => page.evaluate(async base =>
  (await chrome.tabs.query({ url: `${base}/*` })).map(tab => new URL(tab.url).pathname).sort(), base);
const getSnoozed = page => page.evaluate(async () => (await chrome.storage.local.get('snoozedTabs')).snoozedTabs ?? []);

test.afterEach(async ({ testPage }) => {
  if (testPage.isClosed()) return; // The extension was started again
  await testPage.evaluate(async base => {
    await chrome.tabs.remove((await chrome.tabs.query({ url: `${base}/*` })).map(tab => tab.id));
  }, base);
  for (const { id } of await getSnoozed(testPage)) await send(testPage, { action: 'deleteSnoozedTab', tabId: id });
});

test('bulk actions leave selected tabs alone that a search hides', async ({ testPage, context, extensionId }) => {
  for (const path of ['/keep', '/close1', '/close2']) await openTab(testPage, path);
  const dashboard = await openDashboard(context, extensionId, 'tabs');
  await dashboard.fill('#searchTabs', base);
  await expect(dashboard.locator('.tab-card')).toHaveCount(3);
  await dashboard.locator('#tabs h1').click();
  await dashboard.keyboard.press('Control+a');
  await expect(dashboard.locator('#selectedCount')).toHaveText('3 tabs selected');

  await dashboard.fill('#searchTabs', `${base}/close`);
  await expect(dashboard.locator('#selectedCount')).toHaveText('2 tabs selected'); // Says what the buttons act on
  await dashboard.click('#bulkToolbar [data-action="close"]');

  await expect.poll(() => openPaths(testPage)).toEqual(['/keep']);
  await dashboard.close();
});

test('moving and snoozing say so if the selected tabs are gone', async ({ testPage, context, extensionId }) => {
  const dashboard = await openDashboard(context, extensionId, 'tabs');
  for (const action of ['move', 'snooze']) {
    const gone = await openTab(testPage, '/gone');
    const left = await openTab(testPage, '/left');
    await dashboard.evaluate(() => document.dispatchEvent(new Event('updateWindowFilter')));
    await dashboard.fill('#searchTabs', `${base}/gone`);
    await expect(dashboard.locator('.tab-card')).toHaveCount(1);
    await dashboard.locator('.tab-card .tab-checkbox').click();
    // The page learns about it only when it loads the list again
    await dashboard.evaluate(id => chrome.tabs.remove(id), gone);
    await dashboard.click(`#bulkToolbar [data-action="${action}"]`);
    await expect(dashboard.locator('.notification').last()).toHaveText('The selected tabs are no longer open');
    await testPage.evaluate(id => chrome.tabs.remove(id), left);
  }
  await dashboard.close();
});

test('a double click in the snooze dialog snoozes once', async ({ testPage, context, extensionId }) => {
  for (const path of ['/one', '/two']) await openTab(testPage, path);
  const dashboard = await openDashboard(context, extensionId, 'tabs');
  await dashboard.fill('#searchTabs', base);
  await expect(dashboard.locator('.tab-card')).toHaveCount(2);
  await dashboard.locator('#tabs h1').click();
  await dashboard.keyboard.press('Control+a');
  await dashboard.click('#bulkToolbar [data-action="snooze"]');
  await dashboard.dblclick('#snooze-confirm');

  await expect.poll(() => openPaths(testPage)).toEqual([]);
  await testPage.waitForTimeout(500);
  expect(await getSnoozed(testPage)).toHaveLength(2);
  await dashboard.close();
});

test('the setting for where tabs come back also counts if the background has only just started', async ({ testPage, serviceWorkerPage }) => {
  await send(testPage, { action: 'updateSettings', settings: { tabRestorationMode: 'new' } });

  const fromMenu = await openTab(testPage, '/menu');
  await serviceWorkerPage.evaluate(async id => {
    chrome.contextMenus.onClicked.dispatch({ menuItemId: 'snooze-3h' }, await chrome.tabs.get(id));
  }, fromMenu);
  await expect.poll(() => getSnoozed(testPage)).toMatchObject([{ restorationMode: 'new', snoozeReason: 'context_menu_3h' }]);

  // The menu cannot be opened after a stop: Playwright loses the background. A message starts it the same way
  const later = await openTab(testPage, '/later');
  await stopWorker(testPage);
  await send(testPage, { action: 'snoozeTabs', tabIds: [later], minutes: 60 });
  expect(await getSnoozed(testPage)).toMatchObject([{}, { restorationMode: 'new' }]);
});

test('private tabs are neither snoozed nor saved, and are no copies of others', async ({ testPage, context, extensionId }) => {
  // Allowing the extension in private windows starts it again
  const settings = await context.newPage();
  await settings.goto('chrome://extensions');
  await settings.evaluate(async id => {
    await chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true });
    await chrome.developerPrivate.updateExtensionConfiguration({ extensionId: id, incognitoAccess: true });
  }, extensionId);
  await settings.close();
  const openPage = async () => {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/test-page.html`);
    return page;
  };
  await expect(async () => { await (await openPage()).close(); }).toPass({ timeout: 10000 });
  const page = await openPage();

  const normalId = await openTab(page, '/same');
  const { windowId, privateId } = await page.evaluate(async url => {
    const { id, tabs } = await chrome.windows.create({ url, incognito: true });
    for (let i = 0; i < 100 && (await chrome.tabs.get(tabs[0].id)).status !== 'complete'; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return { windowId: id, privateId: tabs[0].id };
  }, `${base}/same`);

  await send(page, { action: 'closeDuplicates' });
  expect(await openPaths(page)).toEqual(['/same', '/same']);
  expect(await send(page, { action: 'snoozeTabs', tabIds: [privateId, normalId], minutes: 60 }))
    .toMatchObject({ count: 1, leftOpen: [{ tabId: privateId, reason: 'private' }] });
  expect((await page.evaluate(id => chrome.tabs.get(id), privateId)).incognito).toBe(true);

  const backup = await send(page, { action: 'exportData', options: { scope: 'all-windows', format: 'json' } });
  expect(JSON.stringify(backup.session)).not.toContain('/same');
  await page.evaluate(id => chrome.windows.remove(id), windowId);
  await page.close();
});

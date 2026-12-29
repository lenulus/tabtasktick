/**
 * Names of windows, the activity log and the keyboard shortcuts, as the user sees them
 */

import fs from 'fs';
import { test, expect } from './fixtures/extension.js';
import { send, openDashboard, openExtensionPage, startWebsite, stopWorker } from './fixtures/pages.js';

let website;

test.beforeAll(async () => {
  website = await startWebsite();
});

test.beforeEach(async ({ testPage }) => {
  await send(testPage, { action: 'clearAllData' });
});

test.afterAll(() => website.stop());

test('the name of a window can be given and removed again', async ({ testPage, context, extensionId }) => {
  const windowId = await testPage.evaluate(async urls => (await chrome.windows.create({ url: urls, focused: false })).id,
    [`${website.base}/1`, `${website.base}/2`]);
  const dashboard = await openDashboard(context, extensionId, 'tabs');
  const option = dashboard.locator(`#windowFilter option[value="${windowId}"]`);
  await expect(option).toHaveText(/^127 Window/);

  for (const [name, shown] of [['My project', /^My project/], ['', /^127 Window/]]) {
    await dashboard.selectOption('#windowFilter', 'rename');
    const input = dashboard.locator(`.rename-input[data-window-id="${windowId}"]`);
    await expect(input).toHaveAttribute('placeholder', '127 Window');
    await input.fill(name);
    await dashboard.click('#saveWindowNames');
    await expect(option).toHaveText(shown);
    await dashboard.reload(); // And stays
    await dashboard.click('.nav-item[data-view="tabs"]');
    await expect(option).toHaveText(shown);
  }

  await testPage.evaluate(id => chrome.windows.remove(id), windowId);
  await dashboard.close();
});

test('the activity log is there right after the background has started, and keeps what it has', async ({ testPage, context, extensionId }) => {
  const openTab = path => testPage.evaluate(async url => (await chrome.tabs.create({ url, active: false })).id, website.base + path);
  const closeTab = async path => send(testPage, { action: 'closeTabs', tabIds: [await openTab(path)] });
  await closeTab('/1');
  await expect.poll(async () => (await send(testPage, { action: 'getActivityLog' })).length).toBe(1);

  for (const count of [1, 2, 3]) {
    await stopWorker(testPage);
    expect(await send(testPage, { action: 'getActivityLog' })).toHaveLength(count);
    const tabId = await openTab(`/${count}`);
    await stopWorker(testPage);
    await send(testPage, { action: 'closeTabs', tabIds: [tabId] }); // The first thing that the background does
    await expect.poll(async () => (await send(testPage, { action: 'getActivityLog' })).length).toBe(count + 1);
  }

  await stopWorker(testPage, { beforeStop: () => expect.poll(() =>
    testPage.evaluate(async () => (await chrome.storage.local.get('activityLog')).activityLog.length)).toBe(4) });
  const dashboard = await openDashboard(context, extensionId, 'history');
  await expect(dashboard.locator('.history-item')).toHaveCount(4);
  await dashboard.close();
});

test('"Rules" in the recent activity shows what rules have done', async ({ testPage, context, extensionId }) => {
  const tabIds = await testPage.evaluate(urls => Promise.all(urls.map(async url => (await chrome.tabs.create({ url, active: false })).id)),
    [`${website.base}/rule`, `${website.base}/by-hand`]);
  await expect.poll(() => testPage.evaluate(async id => (await chrome.tabs.get(id)).url, tabIds[0])).toContain('/rule');
  await send(testPage, { action: 'addRule', rule: {
    name: 'Close it', enabled: true, trigger: { type: 'manual' }, then: [{ type: 'close' }],
    when: { all: [{ subject: 'url', operator: 'ends_with', value: '/rule' }] }
  } });
  const [{ id }] = await testPage.evaluate(async () => (await chrome.storage.local.get('rules')).rules);
  await send(testPage, { action: 'executeRule', ruleId: id });
  await send(testPage, { action: 'closeTabs', tabIds: [tabIds[1]] });

  const dashboard = await openDashboard(context, extensionId, 'overview');
  const items = dashboard.locator('#recentActivity .activity-item');
  await expect(items).toHaveCount(2);
  await dashboard.click('.activity-filter-btn[data-filter="rule"]');
  await expect(items).toHaveText([/Close it/]);
  await dashboard.close();
});

test('every shortcut has a key after the installation, and the options page shows it', async ({ context, extensionId }) => {
  const { commands } = JSON.parse(fs.readFileSync(new URL('../../manifest.json', import.meta.url)));
  const options = await openExtensionPage(context, extensionId, 'options/options.html');
  const keys = await options.evaluate(async () => Object.fromEntries((await chrome.commands.getAll()).map(({ name, shortcut }) => [name, shortcut])));

  for (const [name, { suggested_key: { default: key } }] of Object.entries(commands)) {
    expect(keys[name]).toBe(key);
    await expect(options.locator(`[data-command="${name}"]`)).toHaveText(key);
  }
  await expect(options.locator('[data-command="_execute_action"]')).toHaveText('Not set');
  await options.close();
});

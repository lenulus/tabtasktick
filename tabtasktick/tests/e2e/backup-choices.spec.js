/**
 * What goes into a backup and what is restored from it is up to the user: also without tabs, and
 * also only the tabs that are missing. The details are covered in tests/session-restore.test.js and
 * tests/select-missing-tabs.test.js; this checks the page, and windows in a real browser.
 */

import { Buffer } from 'buffer';
import { test, expect, startBrowser, stopBrowser, getExtensionId } from './fixtures/extension.js';
import { send, startWebsite, openDashboard, openExtensionPage } from './fixtures/pages.js';

let website;

test.beforeAll(async () => { website = await startWebsite(); });
test.afterAll(() => website.stop());

test.beforeEach(async ({ testPage }) => {
  await send(testPage, { action: 'updateRules', rules: [] });
});

const RULE = {
  id: 'mail', name: 'Mail', enabled: false, trigger: { type: 'manual' }, then: [{ action: 'pin' }],
  when: { all: [{ subject: 'url', operator: 'contains', value: 'mail.test' }] }
};

/** Opens a window in the background and waits until its pages are loaded */
async function openWindow(page, paths) {
  const { id, tabs } = await page.evaluate(url => chrome.windows.create({ url, focused: false }), paths.map(path => website.base + path));
  await expect.poll(() => page.evaluate(async windowId => (await chrome.tabs.query({ windowId })).every(tab => tab.status === 'complete'), id)).toBe(true);
  return { id, tabIds: tabs.map(tab => tab.id) };
}

/** The paths of a window, those in a group with its title: "Work: /a" */
const readWindow = (page, windowId) => page.evaluate(async ([id, base]) => {
  const titles = new Map((await chrome.tabGroups.query({ windowId: id })).map(group => [group.id, `${group.title}: `]));
  return (await chrome.tabs.query({ windowId: id })).map(tab => (titles.get(tab.groupId) ?? '') + (tab.url || tab.pendingUrl).slice(base.length));
}, [windowId, website.base]);

const group = (page, tabIds, title) => page.evaluate(async ([ids, name]) => {
  const { windowId } = await chrome.tabs.get(ids[0]);
  await chrome.tabGroups.update(await chrome.tabs.group({ tabIds: ids, createProperties: { windowId } }), { title: name });
}, [tabIds, title]);

const closeTabs = (page, tabIds) => page.evaluate(ids => chrome.tabs.remove(ids), tabIds);
const closeWindow = (page, windowId) => page.evaluate(id => chrome.windows.remove(id), windowId);
const countWindows = page => page.evaluate(async () => (await chrome.windows.getAll()).length);

const chooseFile = (dashboard, backup) => dashboard.setInputFiles('#importFile', {
  name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup))
});

/** Clicks "Backup Now" and returns the content of the file */
async function exportFile(dashboard) {
  await dashboard.evaluate(() => {
    window.savedFile = new Promise(resolve => {
      chrome.downloads.download = async ({ url }) => resolve(await (await fetch(url)).text());
    });
  });
  await dashboard.click('#exportDataBtn');
  return dashboard.evaluate(() => window.savedFile);
}

test('a backup of only rules and settings brings back these, and opens no tab', async ({ context, extensionId, testPage }) => {
  await send(testPage, { action: 'addRule', rule: RULE });
  await send(testPage, { action: 'updateSettings', settings: { theme: 'dark' } });
  const { id } = await openWindow(testPage, ['/secret']);
  const dashboard = await openDashboard(context, extensionId, 'export-import');

  await expect(dashboard.locator('#scopeAllWindows')).toBeVisible();
  for (const name of ['Tabs', 'Snoozed', 'Statistics', 'Collections']) await dashboard.uncheck(`#include${name}`);
  await expect(dashboard.locator('#scopeAllWindows, #includeGroups').filter({ visible: true })).toHaveCount(0);
  const file = await exportFile(dashboard);
  await expect(dashboard.locator('.notification.success')).toHaveText('Exported: 1 rule, settings');
  expect(file).not.toContain('/secret');
  await closeWindow(testPage, id);

  await send(testPage, { action: 'updateRules', rules: [] });
  await send(testPage, { action: 'updateSettings', settings: { theme: 'light' } });
  await chooseFile(dashboard, JSON.parse(file));
  await expect(dashboard.locator('#importSummaryList li')).toHaveText(['1 rule', 'Settings & Preferences']);
  await expect(dashboard.locator('#importOptions input').filter({ visible: true })).toHaveCount(2);
  await expect(dashboard.locator('#importWarning')).toBeHidden();
  const before = await countWindows(testPage);
  await dashboard.click('#confirmImport');

  await expect(dashboard.locator('.notification.success').last()).toHaveText('Successfully imported: 1 rule, settings');
  expect(await send(testPage, { action: 'getRules' })).toMatchObject([{ id: 'mail', name: 'Mail' }]);
  expect((await send(testPage, { action: 'getSettings' })).settings.theme).toBe('dark');
  expect(await countWindows(testPage)).toBe(before);
  await send(testPage, { action: 'updateSettings', settings: { theme: 'system' } });
  await dashboard.close();
});

test('the page says what a format cannot hold, and does nothing if nothing is selected', async ({ context, extensionId }) => {
  const dashboard = await openDashboard(context, extensionId, 'export-import');
  const disabled = () => dashboard.locator('.export-options input:disabled').evaluateAll(inputs => inputs.map(input => input.id));

  await dashboard.check('#formatCSV');
  expect(await disabled()).toEqual(['includeRules', 'includeSnoozed', 'includeSettings', 'includeStatistics', 'includeCollections']);
  await dashboard.check('#formatMarkdown');
  expect(await disabled()).toEqual(['includeSettings', 'includeStatistics', 'includeCollections']);

  await dashboard.check('#formatCSV');
  await dashboard.uncheck('#includeTabs');
  await dashboard.click('#exportDataBtn');
  await expect(dashboard.locator('.notification')).toHaveText('Select at least one thing first');
  await dashboard.close();
});

test('only the tabs that are missing are opened, in their windows, places and groups', async ({ context, extensionId, testPage }) => {
  const work = await openWindow(testPage, ['/a', '/b', '/c', '/d', '/e']);
  await group(testPage, work.tabIds.slice(0, 3), 'Work');
  const reading = await openWindow(testPage, ['/x', '/y']);
  await send(testPage, { action: 'addRule', rule: RULE });
  const backup = await send(testPage, { action: 'exportData', options: { scope: 'all-windows', format: 'json' } });

  await closeTabs(testPage, [work.tabIds[1], work.tabIds[4]]);
  await closeWindow(testPage, reading.id);
  await expect.poll(() => readWindow(testPage, work.id)).toEqual(['Work: /a', 'Work: /c', '/d']);
  const windowsBefore = await testPage.evaluate(async () => (await chrome.windows.getAll()).map(({ id }) => id));

  const dashboard = await openDashboard(context, extensionId, 'export-import');
  await chooseFile(dashboard, backup);
  await expect(dashboard.locator('#importRules')).toBeChecked();
  await dashboard.check('#importMissingTabs');
  await expect(dashboard.locator('#importRules')).not.toBeChecked(); // It is newer here
  await dashboard.check('#importCurrentWindow');
  await expect(dashboard.locator('#importRules')).toBeChecked();
  await dashboard.uncheck('#importRules'); // What the user has chosen stays
  await dashboard.check('#importNewWindows');
  await expect(dashboard.locator('#importRules')).not.toBeChecked();
  await dashboard.check('#importMissingTabs');
  const missing = dashboard.locator('#missingTabs');
  await expect(missing).toContainText(/4 of \d+ tabs are missing:/);
  await expect(missing.locator('details')).toHaveCount(2);
  await missing.locator('summary').first().click();
  await expect(missing.locator('details').first().locator('li')).toHaveText(['/b', '/e']);
  await expect(missing.locator('details').last()).toContainText('Opens in a new window');

  await dashboard.click('#confirmImport');
  await expect(dashboard.locator('.notification.success')).toHaveText('Successfully imported: 1 window, 4 tabs');
  await expect.poll(() => readWindow(testPage, work.id)).toEqual(['Work: /a', 'Work: /b', 'Work: /c', '/d', '/e']);
  const [newId, ...others] = (await testPage.evaluate(async () => (await chrome.windows.getAll()).map(({ id }) => id)))
    .filter(id => !windowsBefore.includes(id));
  expect(others).toEqual([]);
  await expect.poll(() => readWindow(testPage, newId)).toEqual(['/x', '/y']);

  // Once more: now there is nothing to do
  await chooseFile(dashboard, backup);
  await expect(missing).toContainText('No tabs are missing.');
  await dashboard.click('#confirmImport');
  await expect(dashboard.locator('.notification.info').last()).toHaveText('No tabs are missing.');
  await dashboard.close();
  await closeWindow(testPage, work.id);
  await closeWindow(testPage, newId);
});

test('after a restart of Chrome, missing tabs go to the windows with the other ones', async () => {
  test.setTimeout(60000);
  let browser = await startBrowser();
  try {
    let page = await openExtensionPage(browser.context, await getExtensionId(browser.context), 'test-page.html');
    const { id: oldId, tabIds } = await openWindow(page, ['/a', '/b', '/c', '/d', '/e']);
    await group(page, tabIds.slice(1, 4), 'Work');
    const other = await openWindow(page, ['/other-1', '/other-2', '/other-3']);
    const backup = await send(page, { action: 'exportData', options: { scope: 'all-windows', format: 'json' } });
    await closeTabs(page, [tabIds[2], tabIds[4], other.tabIds[0]]);
    await page.waitForTimeout(2500); // Until Chrome has saved which tabs are open
    await browser.context.close();

    browser = await startBrowser({ userDataDir: browser.userDataDir, args: ['--restore-last-session'] });
    page = await openExtensionPage(browser.context, await getExtensionId(browser.context), 'test-page.html');
    const findWindow = path => page.evaluate(async url => (await chrome.tabs.query({})).find(tab => (tab.url || tab.pendingUrl) === url)?.windowId, website.base + path);
    await expect.poll(() => findWindow('/other-3')).toBeTruthy();
    expect(await findWindow('/a')).not.toBe(oldId);

    const result = await send(page, { action: 'importData', data: backup, options: { scope: 'missing-tabs', shouldImportCollections: false } });
    expect(result).toMatchObject({ success: true, imported: { windows: 0, tabs: 3, groups: 0 } });
    expect(await readWindow(page, await findWindow('/a'))).toEqual(['/a', 'Work: /b', 'Work: /c', 'Work: /d', '/e']);
    expect(await readWindow(page, await findWindow('/other-3'))).toEqual(['/other-1', '/other-2', '/other-3']);
  } finally {
    await stopBrowser(browser);
  }
});

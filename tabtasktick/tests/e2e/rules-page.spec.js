/**
 * The Rules page and the popup: what rules did and what templates would do, and opening again what was
 * closed. The details are covered in tests/rules-page.test.js and tests/reopen-tabs.test.js.
 */

import { test, expect } from './fixtures/extension.js';
import { openDashboard, openExtensionPage, send, startWebsite } from './fixtures/pages.js';

let site;

test.beforeAll(async () => { site = await startWebsite(); });
test.afterAll(() => site.stop());

test.beforeEach(async ({ testPage }) => {
  await send(testPage, { action: 'clearAllData' });
});

test.afterEach(async ({ testPage }) => {
  await testPage.evaluate(async prefix => {
    const tabs = await chrome.tabs.query({});
    await chrome.tabs.remove(tabs.filter(tab => tab.url.startsWith(prefix)).map(tab => tab.id));
  }, site.base);
});

/** Opens a tab, waits for its page, and returns its ID */
const openTab = (page, path, options = {}) => page.evaluate(async properties => {
  const { id } = await chrome.tabs.create({ active: false, ...properties });
  while ((await chrome.tabs.get(id)).status !== 'complete') await new Promise(resolve => setTimeout(resolve, 20));
  return id;
}, { url: site.base + path, ...options });

const openPaths = page => page.evaluate(async prefix => (
  (await chrome.tabs.query({})).filter(tab => tab.url.startsWith(prefix)).map(tab => tab.url.slice(prefix.length)).sort()
), site.base);

const addRule = (page, id, name, value, then = [{ action: 'close' }]) => send(page, {
  action: 'addRule',
  rule: { id, name, enabled: true, when: { all: [{ subject: 'url', operator: 'contains', value }] }, then, trigger: { type: 'manual' } }
});

test('a template says what it would do, is added switched off, and leads to its rule', async ({ testPage, context, extensionId }) => {
  for (let i = 0; i < 3; i++) await openTab(testPage, '/same');
  const dashboard = await openDashboard(context, extensionId, 'rules');
  await dashboard.click('#createFirstRuleBtn');
  const row = dashboard.locator('.rule-template[data-template-id="sample_2"]');
  await expect(row).toContainText('Would close 2 tabs now');

  await row.getByRole('button', { name: 'Add' }).click();
  await expect(row).toContainText('Added');
  await expect(row.getByRole('button', { name: 'Show Rule' })).toBeFocused();
  const card = dashboard.locator('.rule-card');
  await expect(card.locator('.rule-week')).toHaveText('Switched off');
  await dashboard.keyboard.press('Enter');
  await expect(card.locator('.rule-toggle')).toBeFocused();

  // It does what the list has said
  await card.locator('.rule-switch').click();
  await expect(card.locator('.rule-week')).not.toHaveText('Switched off');
  await card.getByRole('button', { name: 'Run' }).click();
  await expect.poll(() => openPaths(testPage)).toEqual(['/same']);
  await expect(card.locator('.rule-week')).toHaveText('This week: closed 2 duplicates');

  await dashboard.getByRole('button', { name: 'Done' }).click();
  await expect(dashboard.locator('#addRulePanel')).toBeHidden();
  await dashboard.close();
});

test('the popup lists what rules have closed today, and opens it again', async ({ testPage, context, extensionId }) => {
  let popup = await openExtensionPage(context, extensionId, 'popup/popup.html');
  await expect(popup.locator('#totalTabs')).not.toHaveText('-');
  await expect(popup.locator('#closedTodaySection')).toBeHidden();
  await popup.close();

  await addRule(testPage, 'r1', 'Close the news', '/news');
  for (const path of ['/news/1', '/news/2', '/other']) await openTab(testPage, path);
  await openTab(testPage, '/news/2');
  await send(testPage, { action: 'executeRule', ruleId: 'r1' });
  await expect.poll(() => openPaths(testPage)).toEqual(['/other']);
  await send(testPage, { action: 'closeTabs', tabIds: [await openTab(testPage, '/by-hand')] });

  popup = await openExtensionPage(context, extensionId, 'popup/popup.html');
  const rows = popup.locator('#closedTodayList .closed-page');
  await expect(rows).toHaveCount(2);
  const row = rows.filter({ hasText: '/news/2' });
  await expect(row).toContainText('Close the news · 2 copies');

  await row.getByRole('button', { name: 'Reopen' }).click();
  await expect(row).toContainText('Open again');
  await expect(row.getByRole('button', { name: 'Go to tab' })).toBeFocused();
  expect(await openPaths(testPage)).toEqual(['/news/2', '/news/2', '/other']);

  // It stays in its place while the popup is open, and is gone the next time
  await popup.evaluate(() => { window.close = () => {}; });
  await row.getByRole('button', { name: 'Go to tab' }).click();
  await expect.poll(() => testPage.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0].url)).toBe(`${site.base}/news/2`);
  await popup.reload();
  await expect(rows).toHaveCount(1);

  const dashboardOpened = context.waitForEvent('page');
  await popup.click('#showAllClosed');
  await expect((await dashboardOpened).locator('#closed')).toContainText('/news/1');
  await (await dashboardOpened).close();
  if (!popup.isClosed()) await popup.close();
});

test('"Close Duplicates" in the popup says what it has closed, and "Reopen All" takes it back', async ({ testPage, context, extensionId }) => {
  for (const path of ['/a', '/a', '/a', '/b', '/b', '/c']) await openTab(testPage, path);
  const popup = await openExtensionPage(context, extensionId, 'popup/popup.html');
  await expect(popup.locator('#duplicates')).toHaveText('3');
  await popup.click('#closeDuplicates');
  const box = popup.locator('#closedDuplicates');
  await expect(box.getByRole('status')).toHaveText('Closed 3 duplicate tabs');
  await expect(popup.locator('.closed-pages:visible')).toHaveCount(0);

  await box.getByRole('button', { name: 'Show Which' }).click();
  await expect(box.locator('.closed-page')).toHaveCount(2);
  await expect(box.locator('.closed-page').filter({ hasText: '/a' })).toContainText('127.0.0.1 · 2 copies');

  await box.locator('.closed-page').filter({ hasText: '/b' }).getByRole('button', { name: 'Reopen' }).click();
  await expect(popup.locator('.notification')).toHaveText('1 tab reopened');
  await expect(box.getByRole('status')).toHaveText('Closed 3 duplicate tabs');
  await box.getByRole('button', { name: 'Reopen All' }).click();
  await expect(box.getByRole('status')).toHaveText('3 tabs reopened');
  await expect(popup.locator('#duplicates')).toHaveText('3');
  await expect(box.getByRole('button', { name: 'Reopen All' })).toBeHidden();
  await expect(box.getByRole('button', { name: 'Hide List' })).toBeFocused();
  expect(await openPaths(testPage)).toEqual(['/a', '/a', '/a', '/b', '/b', '/c']);

  await testPage.evaluate(async prefix => {
    const tabs = await chrome.tabs.query({});
    await chrome.tabs.remove(tabs.filter(tab => tab.url.startsWith(prefix)).map(tab => tab.id));
  }, site.base);
  await popup.click('#closeDuplicates');
  await expect(popup.locator('.notification', { hasText: 'No duplicate tabs found' })).toBeVisible();
  await expect(box).toBeHidden();
  await popup.close();
});

test('the buttons of the popup are in view, and stay where they are whatever else is shown', async ({ context, testPage, extensionId }) => {
  for (const path of ['/a', '/a', '/b', '/b']) await openTab(testPage, path);
  const popup = await openExtensionPage(context, extensionId, 'popup/popup.html');
  await expect(popup.locator('#duplicates')).toHaveText('2');
  const getPlaces = () => popup.locator('.quick-actions .action-btn').evaluateAll(buttons => buttons.map(button => {
    const { top, bottom } = button.getBoundingClientRect();
    return [Math.round(top + window.scrollY), Math.round(bottom + window.scrollY)];
  }));

  const banners = ['collectionsBanner', 'testModeBanner', 'reviewPromptBanner'];
  const show = shownId => popup.evaluate(([ids, shownId]) => {
    for (const id of ids) document.getElementById(id).classList.toggle('hidden', id !== shownId);
  }, [banners, shownId]);
  await show(null);
  const places = await getPlaces();
  expect(places).toHaveLength(5);
  expect(Math.max(...places.flat())).toBeLessThan(400); // Chrome shows 600 pixels at most

  for (const id of banners) {
    await show(id);
    await expect(popup.locator(`#${id}`)).toBeVisible();
    expect(await getPlaces()).toEqual(places);
  }
  await popup.click('#closeDuplicates');
  await popup.locator('#closedDuplicates').getByRole('button', { name: 'Show Which' }).click();
  await expect(popup.locator('#closedDuplicatesList .closed-page')).toHaveCount(2);
  await popup.mouse.move(5, 5); // The button under the mouse is raised a little
  await expect.poll(getPlaces).toEqual(places);
  await popup.close();
});

test('a rule that closes the tab in front of the user takes them to the copy in the other window', async ({ testPage }) => {
  await addRule(testPage, 'r1', 'No copies', '/doc', [{ action: 'close-duplicates', keep: 'oldest', scope: 'global' }]);
  const stays = await openTab(testPage, '/doc');
  const [windowId, home] = await testPage.evaluate(async url => {
    const home = (await chrome.windows.getCurrent()).id;
    return [(await chrome.windows.create({ url, focused: true })).id, home];
  }, `${site.base}/other`);
  await openTab(testPage, '/doc', { windowId, active: true });
  const readFront = () => testPage.evaluate(async () => {
    const { id } = await chrome.windows.getLastFocused();
    return [id, (await chrome.tabs.query({ windowId: id, active: true }))[0].id];
  });
  await testPage.evaluate(id => chrome.windows.update(id, { focused: true }), windowId);
  await expect.poll(async () => (await readFront())[0]).toBe(windowId);

  await send(testPage, { action: 'executeRule', ruleId: 'r1' });
  await expect.poll(readFront).toEqual([home, stays]);
  expect(await openPaths(testPage)).toEqual(['/doc', '/other']);
  await testPage.evaluate(id => chrome.windows.remove(id), windowId);
});

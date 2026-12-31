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
  await expect(popup.locator('#closedToday')).toBeHidden();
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

test('the popup has the bar, the buttons, the numbers, the rules and the snoozed tabs in this order', async ({ context, testPage, extensionId }) => {
  for (const path of ['/a', '/a', '/b', '/later']) await openTab(testPage, path);
  await addRule(testPage, 'r1', 'Close the news', '/news');
  await testPage.evaluate(async url => {
    const [{ id }] = await chrome.tabs.query({ url });
    await chrome.runtime.sendMessage({ action: 'snoozeTabs', tabIds: [id], minutes: 60 });
  }, `${site.base}/later`);
  const popup = await openExtensionPage(context, extensionId, 'popup/popup.html');
  await expect(popup.locator('#duplicates')).toHaveText('1');
  await expect(popup.locator('#snoozedSection')).toBeVisible();
  await expect(popup.locator('#collectionsBanner')).toBeVisible();

  const parts = ['.header', '#collectionsBanner', '.quick-actions', '.stats', '.rules', '#snoozedSection', '.footer'];
  const places = await popup.evaluate(selectors => selectors.map(selector => {
    const { top, bottom } = document.querySelector(selector).getBoundingClientRect();
    return [top, bottom];
  }), parts);
  places.slice(1).forEach(([top], i) => expect(top).toBeGreaterThanOrEqual(places[i][1] - 1));
  expect(places[3][1]).toBeLessThan(420); // Chrome shows 600 pixels at most: the rules begin above the fold
  expect((await popup.locator('.action-btn').allInnerTexts()).map(text => text.trim().split('\n')[0])).toEqual([
    'Close Duplicates', 'Group by Domain', 'Snooze Tab', 'Snooze Window', 'Suspend Inactive', 'Save This Window'
  ]);
  await popup.close();
});

test('each number of the popup opens its page on the dashboard', async ({ context, testPage, extensionId }) => {
  for (const path of ['/a', '/a']) await openTab(testPage, path);
  await send(testPage, { action: 'createCollection', params: { name: 'Work' } });
  for (const [id, number, address] of [['duplicates', '1', '?filter=duplicates#tabs'], ['collectionsCount', '1', '#collections'], ['tasksCount', '0', '#tasks']]) {
    const popup = await openExtensionPage(context, extensionId, 'popup/popup.html');
    await expect(popup.locator(`#${id}`)).toHaveText(number);
    const dashboardOpened = context.waitForEvent('page');
    await popup.locator('.stat', { has: popup.locator(`#${id}`) }).press('Enter');
    const dashboard = await dashboardOpened;
    await expect(dashboard).toHaveURL(`chrome-extension://${extensionId}/dashboard/dashboard.html${address}`);
    await dashboard.close();
    if (!popup.isClosed()) await popup.close();
  }
});

test('the bar of the popup is there from the start or not at all, so the buttons never move by themselves', async ({ context, testPage, extensionId }) => {
  for (const path of ['/a', '/a', '/b', '/b']) await openTab(testPage, path);
  const allBars = '#collectionsBanner, #testModeBanner, #reviewPromptBanner';

  /** Opens the popup, and notes the places of its buttons in each frame in which they can be seen */
  async function openPopup() {
    const popup = await context.newPage();
    await popup.addInitScript(() => {
      window.places = new Set();
      requestAnimationFrame(function note() {
        const buttons = [...document.querySelectorAll('.action-btn')];
        if (buttons.length > 0 && window.getComputedStyle(buttons[0]).visibility === 'visible') {
          window.places.add(buttons.map(button => Math.round(button.getBoundingClientRect().top + window.scrollY)).join(' '));
        }
        requestAnimationFrame(note);
      });
    });
    await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
    await expect(popup.locator('#duplicates')).not.toHaveText('-');
    await expect(popup.locator('#tasksCount')).not.toHaveText('-');
    await popup.waitForFunction(() => window.places.size > 0);
    await popup.waitForTimeout(300); // Long enough for a bar that comes too late
    return popup;
  }
  const readPlaces = popup => popup.evaluate(() => [...window.places]);
  const setStorage = values => testPage.evaluate(items => chrome.storage.local.set(items), values);

  // A new user has no collections
  let popup = await openPopup();
  await expect(popup.locator('#collectionsBanner')).toBeVisible();
  expect(await readPlaces(popup)).toHaveLength(1);
  await popup.close();

  // The review prompt takes its place, and the warning about Test Mode takes the place of both
  await setStorage({ reviewPrompt: { devForceShow: true } });
  popup = await openPopup();
  await expect(popup.locator(allBars).filter({ visible: true })).toHaveAttribute('id', 'reviewPromptBanner');
  expect(await readPlaces(popup)).toHaveLength(1);
  await popup.close();
  await setStorage({ testModeActive: true });
  popup = await openPopup();
  await expect(popup.locator(allBars).filter({ visible: true })).toHaveAttribute('id', 'testModeBanner');
  expect(await readPlaces(popup)).toHaveLength(1);
  await popup.close();

  // Without a bar, and with what "Close Duplicates" shows
  await setStorage({ testModeActive: false, reviewPrompt: { devForceShow: false }, bannerDismissed: Date.now() });
  popup = await openPopup();
  await expect(popup.locator(allBars).filter({ visible: true })).toHaveCount(0);
  await popup.click('#closeDuplicates');
  await popup.locator('#closedDuplicates').getByRole('button', { name: 'Show Which' }).click();
  await expect(popup.locator('#closedDuplicatesList .closed-page')).toHaveCount(2);
  const places = await readPlaces(popup); // A button under the mouse is raised by two pixels
  const isSamePlace = place => place.split(' ').every((top, i) => Math.abs(top - places[0].split(' ')[i]) <= 2);
  expect(places.filter(place => !isSamePlace(place))).toEqual([]);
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

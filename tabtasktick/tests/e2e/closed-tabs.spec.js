/**
 * Everything that TabTaskTick closes is on the page "Closed Tabs" and can be opened again. The
 * details are covered in tests/closed-tabs.test.js; this checks them in a real browser.
 */

import { test, expect, startBrowser, stopBrowser, getExtensionId } from './fixtures/extension.js';
import { send, startWebsite, openDashboard, openExtensionPage, stopWorker } from './fixtures/pages.js';

let website;

test.beforeAll(async () => { website = await startWebsite(); });
test.afterAll(() => website.stop());

test.beforeEach(async ({ testPage }) => {
  await send(testPage, { action: 'clearClosedTabs' });
  await send(testPage, { action: 'updateRules', rules: [] });
});

/** Opens a window in the background and waits until its pages are loaded */
async function openWindow(page, paths) {
  const { id, tabs } = await page.evaluate(url => chrome.windows.create({ url, focused: false }), paths.map(path => website.base + path));
  await expect.poll(async () => (await readWindow(page, id)).tabs.every(tab => tab.status === 'complete')).toBe(true);
  return { id, tabIds: tabs.map(tab => tab.id) };
}

const readWindow = (page, windowId) => page.evaluate(async id => ({
  tabs: await chrome.tabs.query({ windowId: id }),
  groups: await chrome.tabGroups.query({ windowId: id })
}), windowId);

const readPaths = async (page, windowId) => (await readWindow(page, windowId)).tabs.map(tab => (tab.url || tab.pendingUrl).slice(website.base.length));

const group = (page, tabIds, properties) => page.evaluate(async ([ids, more]) => {
  const { windowId } = await chrome.tabs.get(ids[0]);
  const groupId = await chrome.tabs.group({ tabIds: ids, createProperties: { windowId } });
  await chrome.tabGroups.update(groupId, more);
  return groupId;
}, [tabIds, properties]);

const readClosed = async page => (await send(page, { action: 'getClosedTabs' })).map(({ url }) => url.slice(website.base.length));
const closeWindow = (page, windowId) => page.evaluate(id => chrome.windows.remove(id), windowId);

const closeByRule = (path, more) => ({
  id: 'closer', name: 'Close <b>old</b> tabs', enabled: true, trigger: { type: 'manual' }, then: [{ action: 'close' }],
  when: { all: [{ subject: 'url', operator: 'contains', value: website.base + path }] },
  ...more
});

test('a tab that a rule has closed is opened again in its place and its group', async ({ context, extensionId, testPage }) => {
  const { id, tabIds } = await openWindow(testPage, ['/a', '/b', '/c', '/d']);
  await group(testPage, tabIds.slice(0, 3), { title: 'Work', color: 'green' });
  await send(testPage, { action: 'addRule', rule: closeByRule('/b') });
  await send(testPage, { action: 'executeRule', ruleId: 'closer' });
  await expect.poll(() => readPaths(testPage, id)).toEqual(['/a', '/c', '/d']);

  const page = await openDashboard(context, extensionId, 'closed');
  const card = page.locator('.closed-group');
  await expect(card.locator('h3')).toHaveText('Rule: Close <b>old</b> tabs');
  await expect(card.locator('p')).toContainText('Today');
  await expect(card.locator('.closed-tab-title')).toHaveText(['/b']);

  await card.locator('[data-action="reopen"]').press('Enter');
  await expect(card.locator('.closed-tab-open')).toBeVisible();
  await expect(card.locator('[data-action="go-to-tab"]')).toBeFocused();
  const { tabs, groups } = await readWindow(testPage, id);
  expect(tabs.map(tab => [(tab.url || tab.pendingUrl).slice(website.base.length), tab.groupId === groups[0].id])).toEqual([['/a', true], ['/b', true], ['/c', true], ['/d', false]]);
  expect(tabs[1].active).toBe(false);
  expect(await readClosed(testPage)).toEqual([]);
  expect((await send(testPage, { action: 'getActivityLog' }))[0].details).toBe('reopened 1 tab');

  await card.locator('[data-action="go-to-tab"]').click();
  await expect.poll(async () => (await readWindow(testPage, id)).tabs.find(tab => tab.active).id).toBe(tabs[1].id);
  await closeWindow(testPage, id);
});

test('a closed window comes back as a window, and duplicates where they were', async ({ context, extensionId, testPage }) => {
  const first = await openWindow(testPage, ['/a', '/same', '/same']);
  const second = await openWindow(testPage, ['/x', '/y', '/z']);
  await group(testPage, second.tabIds.slice(1), { title: 'Reading', color: 'blue' });

  await send(testPage, { action: 'closeDuplicates' });
  await send(testPage, { action: 'closeWindow', windowId: second.id });
  await expect.poll(() => readClosed(testPage)).toHaveLength(4);
  expect(await readPaths(testPage, first.id)).toEqual(['/a', '/same']);

  const page = await openDashboard(context, extensionId, 'closed');
  await expect(page.locator('.closed-group h3')).toHaveText(['You closed a window', 'You closed duplicates']);
  await page.locator('.closed-group').first().locator('[data-action="reopen-all"]').click();
  await expect(page.locator('.closed-tab-open')).toHaveCount(3);
  await page.locator('[data-action="reopen"]').click();
  await expect(page.locator('.closed-tab-open')).toHaveCount(4);

  expect(await readPaths(testPage, first.id)).toEqual(['/a', '/same', '/same']);
  const { windowId } = (await testPage.evaluate(() => chrome.tabs.query({}))).find(tab => (tab.url || tab.pendingUrl) === `${website.base}/x`);
  expect(windowId).not.toBe(first.id);
  expect(await readPaths(testPage, windowId)).toEqual(['/x', '/y', '/z']);
  expect((await readWindow(testPage, windowId)).groups).toMatchObject([{ title: 'Reading', color: 'blue' }]);

  await closeWindow(testPage, first.id);
  await closeWindow(testPage, windowId);
});

test('a rule that runs on its own does not close a reopened tab again, and one that the user runs does', async ({ testPage }) => {
  const { id } = await openWindow(testPage, ['/keep', '/again']);
  await send(testPage, { action: 'addRule', rule: closeByRule('/again', { trigger: { type: 'immediate', debounce: true, debounceDuration: '100ms' } }) });
  const wakeUpRule = async () => { // Any new tab starts it
    const tab = await testPage.evaluate(url => chrome.tabs.create({ url, active: false }), `${website.base}/new`);
    await testPage.waitForTimeout(1500);
    await testPage.evaluate(tabId => chrome.tabs.remove(tabId), tab.id);
  };
  await wakeUpRule();
  await expect.poll(() => readClosed(testPage)).toEqual(['/again']);

  const [{ id: closedId }] = await send(testPage, { action: 'getClosedTabs' });
  await send(testPage, { action: 'reopenClosedTabs', ids: [closedId] });
  await stopWorker(testPage); // It must not forget this
  await wakeUpRule();
  expect(await readPaths(testPage, id)).toEqual(['/keep', '/again']);

  await send(testPage, { action: 'executeRule', ruleId: 'closer' });
  await expect.poll(() => readPaths(testPage, id)).toEqual(['/keep']);
  await closeWindow(testPage, id);
});

test('search, more rows, the rule, and an empty list', async ({ context, extensionId, testPage }) => {
  const paths = Array.from({ length: 12 }, (_, n) => `/page-${n + 1}`);
  const { id } = await openWindow(testPage, ['/keep', ...paths]);
  await send(testPage, { action: 'addRule', rule: closeByRule('/page') });
  await send(testPage, { action: 'executeRule', ruleId: 'closer' });
  await expect.poll(() => readClosed(testPage)).toEqual(paths);

  const page = await openDashboard(context, extensionId, 'closed');
  const titles = page.locator('.closed-tab-title');
  await expect(titles).toHaveCount(8);
  await page.locator('[data-action="show-more"]').click();
  await expect(titles).toHaveText(paths);

  await page.fill('#searchClosed', 'PAGE-1');
  await expect(titles).toHaveText(['/page-1', '/page-10', '/page-11', '/page-12']);
  await page.locator('[data-action="reopen-all"]').click(); // Only those that are shown
  await expect(page.locator('.closed-tab-open')).toHaveCount(4);
  expect(await readPaths(testPage, id)).toEqual(['/keep', '/page-1', '/page-10', '/page-11', '/page-12']);
  await page.fill('#searchClosed', 'nothing');
  await expect(page.locator('#closed .empty-state')).toHaveText('No closed tab matches your search');
  await page.fill('#searchClosed', '');

  await page.locator('[data-action="change-rule"]').click();
  await page.fill('#ruleName', 'Another name');
  await page.click('#saveRuleBtn');
  await expect(page.locator('#ruleModal')).toBeHidden();
  expect(await send(testPage, { action: 'getRules' })).toMatchObject([{ id: 'closer', name: 'Another name' }]);
  await expect(page.locator('#closed')).toBeVisible();

  page.on('dialog', dialog => dialog.accept());
  await page.click('#clearClosed');
  await expect(page.locator('#closed .empty-state h3')).toHaveText('No closed tabs');
  await expect(page.locator('#clearClosed')).toBeHidden();
  expect(await readClosed(testPage)).toEqual([]);
  await closeWindow(testPage, id);
});

test('a tab counts as closed only once it is', async ({ testPage, context }) => {
  const { id, tabIds } = await openWindow(testPage, ['/keep', '/asks']);
  const asking = context.pages().find(page => page.url().endsWith('/asks'));
  await asking.evaluate(() => { window.onbeforeunload = event => event.preventDefault(); });
  await asking.click('body', { force: true }); // Chrome only asks if the user has used the page
  const question = asking.waitForEvent('dialog');

  testPage.evaluate(tabId => chrome.runtime.sendMessage({ action: 'closeTabs', tabIds: [tabId] }), tabIds[1]).catch(() => {});
  const dialog = await question;
  await testPage.waitForTimeout(300);
  expect(await readClosed(testPage)).toEqual([]);

  await dialog.accept();
  await expect.poll(() => readClosed(testPage)).toEqual(['/asks']);
  await closeWindow(testPage, id);
});

test('after a restart of Chrome, a tab goes to its old window', async () => {
  test.setTimeout(60000);
  let browser = await startBrowser();
  try {
    let page = await openExtensionPage(browser.context, await getExtensionId(browser.context), 'test-page.html');
    const other = await openWindow(page, ['/other-1', '/other-2']);
    const { tabIds } = await openWindow(page, ['/a', '/b', '/c', '/d']);
    await group(page, tabIds.slice(1, 3), { title: 'Work', color: 'red' });
    await send(page, { action: 'closeTabs', tabIds: [tabIds[1]] });
    await expect.poll(() => readClosed(page)).toEqual(['/b']);
    await page.waitForTimeout(2500); // Until the open windows are saved
    await browser.context.close();

    browser = await startBrowser({ userDataDir: browser.userDataDir, args: ['--restore-last-session'] });
    page = await openExtensionPage(browser.context, await getExtensionId(browser.context), 'test-page.html');
    const [closedTab] = await send(page, { action: 'getClosedTabs' });
    const { failed } = await send(page, { action: 'reopenClosedTabs', ids: [closedTab.id] });
    expect(failed).toEqual([]);

    const tabs = await page.evaluate(() => chrome.tabs.query({}));
    const { windowId } = tabs.find(tab => tab.url === `${website.base}/a`);
    expect(windowId).not.toBe(other.id);
    expect(await readPaths(page, windowId)).toEqual(['/a', '/b', '/c', '/d']);
    const { groups, tabs: windowTabs } = await readWindow(page, windowId);
    expect(groups).toMatchObject([{ title: 'Work', color: 'red' }]);
    expect(windowTabs.map(tab => tab.groupId === groups[0].id)).toEqual([false, true, true, false]);
  } finally {
    await stopBrowser(browser);
  }
});

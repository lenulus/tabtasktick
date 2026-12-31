/**
 * Rules with a tab limit: made in the rule editor, and run by Chrome's events. The details are covered
 * in tests/tab-limit.test.js; this checks them in a real browser.
 */

import { test, expect } from './fixtures/extension.js';
import { send, startWebsite, openDashboard } from './fixtures/pages.js';

let website;

test.beforeAll(async () => { website = await startWebsite(); });
test.afterAll(() => website.stop());

test.beforeEach(async ({ testPage }) => {
  await send(testPage, { action: 'clearClosedTabs' });
  await send(testPage, { action: 'updateRules', rules: [] });
});

test.afterEach(({ testPage }) => testPage.evaluate(async () => {
  await chrome.tabs.remove((await chrome.tabs.query({ url: 'http://127.0.0.1/*' })).map(tab => tab.id));
}));

/** Opens a window in the background and waits until its pages are loaded. The first one is active */
async function openWindow(page, paths) {
  const { id } = await page.evaluate(url => chrome.windows.create({ url, focused: false }), paths.map(path => website.base + path));
  await expect.poll(() => page.evaluate(async windowId => (await chrome.tabs.query({ windowId })).every(tab => tab.status === 'complete'), id)).toBe(true);
  return id;
}

const openTab = (page, windowId, path) => page.evaluate(tab => chrome.tabs.create(tab), { windowId, url: website.base + path, active: false });
const readPaths = (page, windowId, filter = {}) => page.evaluate(async ([query, start]) => (
  (await chrome.tabs.query(query)).map(tab => (tab.url || tab.pendingUrl).slice(start))
), [{ windowId, ...filter }, website.base.length]);
const countTabs = page => page.evaluate(async () => (await chrome.tabs.query({})).length);

test('a rule from the editor closes the tabs that were not used for longest, and only as many as needed', async ({ context, extensionId, testPage }) => {
  const first = await openWindow(testPage, ['/a1', '/a2', '/a3']);
  const second = await openWindow(testPage, ['/b1', '/b2', '/b3']);
  await testPage.evaluate(async url => { // Used a moment ago
    const [tab] = await chrome.tabs.query({ url });
    await chrome.tabs.update(tab.id, { active: true });
  }, `${website.base.replace(/:\d+$/, '')}/a2`);

  const dashboard = await openDashboard(context, extensionId, 'rules');
  await dashboard.click('#addRuleDropdown');
  await dashboard.click('#addCustomRuleBtn');
  await dashboard.fill('#ruleName', 'Not too many');
  await expect(dashboard.locator('.tab-limit-details')).toBeHidden();

  // The rule can do without conditions, but not with one that is not filled in
  const result = dashboard.locator('.tab-limit-result');
  const total = await countTabs(testPage);
  await dashboard.check('#tabLimitOn');
  await expect(dashboard.locator('#tabLimitCount')).toHaveValue('100');
  await expect(dashboard.locator('#tabLimitScope')).toHaveValue('all');
  await expect(result).toContainText('Complete the conditions');
  await dashboard.click('.remove-condition');
  await expect(dashboard.locator('#conditionPreview')).toHaveText('Every tab');
  await expect(result).toHaveText(`You have ${total} tabs open.`);

  await dashboard.click('.add-condition');
  await dashboard.fill('.value-string', website.base);
  await dashboard.click('#addActionBtn');
  await dashboard.selectOption('#newActionType', 'close');
  await dashboard.click('.add-action-confirm');
  await expect(result).toHaveText(`You have ${total} tabs open. This rule would do nothing now.`);
  await dashboard.fill('#tabLimitCount', String(total - 1));
  await expect(result).toHaveText(`You have ${total} tabs open. This rule would close 1 tab now.`);
  await dashboard.fill('#tabLimitCount', '1');
  await expect(result).toContainText('would close 4 tabs now. There are not enough tabs that match');
  await dashboard.selectOption('#tabLimitScope', 'window');
  await dashboard.fill('#tabLimitCount', '2');
  await expect(result).toContainText('windows are over this limit. This rule would close 2 tabs now.');

  // At the limit now, so that the next tab is one too many
  await dashboard.selectOption('#tabLimitScope', 'all');
  await dashboard.fill('#tabLimitCount', String(total));
  await dashboard.fill('#debounceDuration', '0.1');
  await dashboard.click('#saveRuleBtn');
  await expect(dashboard.locator('.rule-limit')).toHaveText(`Tab limit: more than ${total} tabs in all windows together · as many as needed`);

  await openTab(testPage, second, '/b4');
  await expect.poll(() => readPaths(testPage, first)).toEqual(['/a1', '/a2']); // The user has only just left /a1
  expect(await readPaths(testPage, second)).toEqual(['/b1', '/b2', '/b3', '/b4']);
  await dashboard.close();
});

test('a tab that the user opens again stays, and counts', async ({ testPage }) => {
  const id = await openWindow(testPage, ['/1', '/2', '/3', '/4']);
  const total = await countTabs(testPage);
  await send(testPage, { action: 'addRule', rule: {
    id: 'limit', name: 'Not too many', enabled: true, tabLimit: { count: total - 1, scope: 'all', onlyAsNeeded: true },
    when: { all: [{ subject: 'url', operator: 'contains', value: website.base }] },
    then: [{ type: 'close' }], trigger: { type: 'immediate', debounceDuration: 0.1 }
  } });
  await send(testPage, { action: 'executeRule', ruleId: 'limit' });
  await expect.poll(() => readPaths(testPage, id)).toEqual(['/1', '/3', '/4']);

  const [closed] = await send(testPage, { action: 'getClosedTabs' });
  expect(closed.closedBy).toMatchObject({ type: 'rule', ruleName: 'Not too many' });
  await send(testPage, { action: 'reopenClosedTabs', ids: [closed.id] });
  await expect.poll(() => readPaths(testPage, id)).toEqual(['/1', '/2', '/4']);

  const { isBelowLimit } = await send(testPage, { action: 'executeRule', ruleId: 'limit' });
  expect(isBelowLimit).toBe(true);
});

test('a rule that suspends stops when few enough tabs of a window are loaded', async ({ testPage }) => {
  const large = await openWindow(testPage, ['/1', '/2', '/3', '/4', '/5']);
  const small = await openWindow(testPage, ['/6', '/7']);
  await send(testPage, { action: 'addRule', rule: {
    id: 'limit', name: 'Free memory', enabled: false, tabLimit: { count: 3, scope: 'window', onlyAsNeeded: true },
    when: { all: [{ subject: 'url', operator: 'contains', value: website.base }] },
    then: [{ type: 'suspend' }], trigger: { type: 'manual' }
  } });

  const preview = await send(testPage, { action: 'previewRule', ruleId: 'limit' });
  expect(preview).toMatchObject({ affectedCount: 2, tabLimit: { windowsOver: 1, tooMany: 2 } });
  for (const expected of [{ actionCount: 2, isBelowLimit: false }, { actionCount: 0, isBelowLimit: true }]) {
    expect(await send(testPage, { action: 'executeRule', ruleId: 'limit' })).toMatchObject(expected);
    expect(await readPaths(testPage, large, { discarded: true })).toEqual(['/2', '/3']);
  }
  expect(await readPaths(testPage, small, { discarded: true })).toEqual([]);
});

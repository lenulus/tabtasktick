/**
 * Rules must only close the tabs they are meant to close. The matching itself is covered in
 * tests/rule-matching.test.js; this checks it with real tabs, settings and the rule editor.
 */

import http from 'http';
import { test, expect } from './fixtures/extension.js';

let server;
let base;

test.beforeAll(async () => {
  server = http.createServer((request, response) => {
    if (request.url.startsWith('/slow')) return; // Never answers, so the tab keeps loading
    response.setHeader('content-type', 'text/html');
    response.end(`<title>${request.url}</title>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const send = (page, message) => page.evaluate(m => chrome.runtime.sendMessage(m), message);

/** Paths of the open test tabs, sorted. A tab that is still loading shows its destination. */
const openPaths = page => page.evaluate(async prefix => {
  const tabs = await chrome.tabs.query({});
  return tabs.map(tab => tab.url || tab.pendingUrl).filter(url => url.startsWith(prefix)).map(url => url.slice(prefix.length)).sort();
}, base);

/** Replaces the test tabs. */
async function openTabs(page, paths, pinned = []) {
  await page.evaluate(async ({ prefix, paths, pinned }) => {
    const old = (await chrome.tabs.query({})).filter(tab => (tab.url || tab.pendingUrl).startsWith(prefix));
    await chrome.tabs.remove(old.map(tab => tab.id));
    for (const path of paths) {
      await chrome.tabs.create({ url: prefix + path, active: false, pinned: pinned.includes(path) });
    }
  }, { prefix: base, paths, pinned });

  const loaded = paths.filter(path => !path.startsWith('/slow')).length;
  await expect.poll(() => page.evaluate(async prefix =>
    (await chrome.tabs.query({ status: 'complete' })).filter(tab => tab.url.startsWith(prefix)).length, base)).toBe(loaded);
}

const site = { subject: 'domain', operator: 'eq', value: '127.0.0.1' };

async function runCloseRule(page, conditions, flags) {
  const rule = { id: 'safety', flags, name: 'Safety', enabled: false, when: { all: [site, ...conditions] }, then: [{ type: 'close' }], trigger: { type: 'manual' } };
  await send(page, { action: 'updateRules', rules: [rule] });
  await send(page, { action: 'executeRule', ruleId: rule.id });
  return openPaths(page);
}

test.describe('Rule safety', () => {
  test('NOT closes the other tabs and keeps the ones it names', async ({ testPage }) => {
    await openTabs(testPage, ['/keep', '/a', '/b']);
    expect(await runCloseRule(testPage, [{ subject: 'url', operator: 'contains', value: '/keep', not: true }])).toEqual(['/keep']);
  });

  test('a blank condition closes nothing', async ({ testPage }) => {
    await openTabs(testPage, ['/a', '/b']);
    expect(await runCloseRule(testPage, [{ subject: 'url', operator: 'contains', value: '' }])).toEqual(['/a', '/b']);
  });

  test('tabs that are still loading are not duplicates of each other', async ({ testPage }) => {
    await openTabs(testPage, ['/slow1', '/slow2', '/slow3', '/page', '/page']);
    await send(testPage, { action: 'closeDuplicates' });
    expect(await openPaths(testPage)).toEqual(['/page', '/slow1', '/slow2', '/slow3']);
  });

  test('pinned tabs are kept by a rule that protects them, whatever the settings say, also if the worker has just started', async ({ testPage }) => {
    for (const isProtected of [true, false]) {
      await send(testPage, { action: 'updateSettings', settings: { skipPinnedByDefault: !isProtected } });
      await openTabs(testPage, ['/pinned', '/normal'], ['/pinned']);
      const session = await testPage.context().newCDPSession(testPage);
      await session.send('ServiceWorker.enable');
      await session.send('ServiceWorker.stopAllWorkers');
      await session.detach();
      expect(await runCloseRule(testPage, [], { skipPinned: isProtected })).toEqual(isProtected ? ['/pinned'] : []);
    }
  });

  test('the Options page shows and saves the protection setting', async ({ page, testPage, extensionId }) => {
    const open = () => page.goto(`chrome-extension://${extensionId}/options/options.html`);
    const readSettings = () => page.evaluate(async () => (await chrome.storage.local.get('settings')).settings);
    const checkbox = page.locator('#skipPinnedByDefault');

    await send(testPage, { action: 'updateSettings', settings: { skipPinnedByDefault: false } });
    await open();
    await expect(checkbox).not.toBeChecked();
    await checkbox.evaluate(element => element.click());
    await expect.poll(async () => (await readSettings()).skipPinnedByDefault).toBe(true);
    expect(await readSettings()).not.toHaveProperty('settings');
    await open();
    await expect(checkbox).toBeChecked();
  });

  test('the rule editor does not save a blank condition', async ({ page, extensionId }) => {
    const messages = [];
    page.on('dialog', async dialog => {
      messages.push(dialog.message());
      await dialog.accept();
    });
    await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#rules`);
    await page.click('#addRuleDropdown');
    await page.click('#addCustomRuleBtn');
    await page.fill('#ruleName', 'From the editor');
    await page.click('#addActionBtn');
    await page.selectOption('#newActionType', 'close');
    await page.click('.add-action-confirm');
    await expect(page.locator('#newActionType')).toHaveCount(0);

    const isSaved = () => page.evaluate(async () =>
      ((await chrome.storage.local.get('rules')).rules || []).some(rule => rule.name === 'From the editor'));

    await page.click('#saveRuleBtn');
    await expect.poll(() => messages).toEqual([expect.stringContaining('URL')]);
    expect(await isSaved()).toBe(false);

    await page.fill('.value-string', '/keep');
    await page.check('.not-checkbox');
    await page.click('#saveRuleBtn');
    await expect.poll(isSaved).toBe(true);
    await expect(page.locator('.rules-container')).toContainText('NOT (URL contains /keep)');
    await send(page, { action: 'updateRules', rules: [] });
  });
});

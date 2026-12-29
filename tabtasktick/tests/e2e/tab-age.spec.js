/**
 * The age of a tab counts from when it was opened, also after Chrome has stopped the background,
 * suspended the tab, or was closed and started again. The details are covered in
 * tests/tab-times.test.js; this checks them in a real browser.
 */

import { test, expect, startBrowser, stopBrowser, getExtensionId } from './fixtures/extension.js';
import { send, startWebsite, openExtensionPage, stopWorker } from './fixtures/pages.js';

let website;

test.beforeAll(async () => { website = await startWebsite(); });
test.afterAll(() => website.stop());

const openTab = (page, path) => page.evaluate(url => chrome.tabs.create({ url, active: false }), website.base + path);

/** When each open tab of the website was opened, as a backup has it */
async function readCreationTimes(page) {
  const { session } = await send(page, { action: 'exportData', options: { format: 'json' } });
  return Object.fromEntries(session.tabs
    .filter(tab => tab.url.startsWith(website.base))
    .map(tab => [tab.url.slice(website.base.length), Date.parse(tab.createdAt)]));
}

/** Uses a tab for a moment, so that Chrome notes that it was just used */
async function useTab(page, tabId) {
  await page.evaluate(id => chrome.tabs.update(id, { active: true }), tabId);
  await page.bringToFront();
}

test('a rule about the age of tabs works after the background was stopped', async ({ testPage }) => {
  const old = await openTab(testPage, '/old');
  await testPage.waitForTimeout(5000);
  const newSince = Date.now();
  await openTab(testPage, '/new');
  await useTab(testPage, old.id); // An old tab, but one that was just used
  await testPage.waitForTimeout(2200); // Until it is saved
  await stopWorker(testPage);

  // Between the ages of the two tabs, however long the steps above took
  const age = `${Math.round((Date.now() - newSince) / 1000) + 3}s`;
  await send(testPage, { action: 'addRule', rule: {
    id: 'aged', name: 'Aged', enabled: true, trigger: { type: 'manual' }, then: [{ action: 'close' }],
    when: { all: [{ subject: 'url', operator: 'contains', value: website.base }, { subject: 'age', operator: 'gt', value: age }] }
  } });
  await send(testPage, { action: 'executeRule', ruleId: 'aged' });

  await expect.poll(async () => Object.keys(await readCreationTimes(testPage))).toEqual(['/new']);
});

test('a suspended tab keeps its age', async ({ testPage }) => {
  const { id } = await openTab(testPage, '/suspended');
  await expect.poll(() => testPage.evaluate(async tabId => (await chrome.tabs.get(tabId)).status, id)).toBe('complete');
  const before = await readCreationTimes(testPage);
  await testPage.waitForTimeout(1500);

  await send(testPage, { action: 'suspendInactiveTabs' });
  await expect.poll(() => testPage.evaluate(async url => (await chrome.tabs.query({})).find(tab => tab.url === url)?.discarded, `${website.base}/suspended`)).toBe(true);

  expect(await readCreationTimes(testPage)).toEqual(before);
});

test.describe('after a restart of Chrome', () => {
  const EIGHT_DAYS = 8 * 24 * 60 * 60 * 1000;

  /** Makes the tabs of the website look as if they had been opened eight days ago, and waits until that is saved */
  async function makeOld(page) {
    const ids = await page.evaluate(async base => (await chrome.tabs.query({})).filter(tab => tab.url.startsWith(base)).map(tab => tab.id), website.base);
    for (const tabId of ids) await send(page, { action: 'setTestTabTime', tabId, timeData: { created: Date.now() - EIGHT_DAYS } });
    await page.waitForTimeout(2500);
  }

  test('tabs that Chrome opens again keep their age', async () => {
    test.setTimeout(60000);
    let browser = await startBrowser();
    try {
      let page = await openExtensionPage(browser.context, await getExtensionId(browser.context), 'test-page.html');
      for (const path of ['/a', '/b', '/c']) await openTab(page, path);
      await makeOld(page);
      const before = await readCreationTimes(page);
      expect(Object.keys(before)).toEqual(['/a', '/b', '/c']);

      await browser.context.close();
      browser = await startBrowser({ userDataDir: browser.userDataDir, args: ['--restore-last-session'] });

      page = await openExtensionPage(browser.context, await getExtensionId(browser.context), 'test-page.html');
      expect(await readCreationTimes(page)).toEqual(before);
    } finally {
      await stopBrowser(browser);
    }
  });

  test('pages that Chrome is set to open at every start are new each time', async () => {
    test.setTimeout(60000);
    const startPages = ['/mail', '/calendar', '/news'].map(path => website.base + path);
    let browser = await startBrowser({ startPages });
    try {
      let page = await openExtensionPage(browser.context, await getExtensionId(browser.context), 'test-page.html');
      await makeOld(page);
      await page.close();

      await browser.context.close();
      const restart = Date.now();
      browser = await startBrowser({ userDataDir: browser.userDataDir, startPages });

      page = await openExtensionPage(browser.context, await getExtensionId(browser.context), 'test-page.html');
      const created = await readCreationTimes(page);
      expect(Object.keys(created)).toEqual(['/mail', '/calendar', '/news']);
      for (const time of Object.values(created)) expect(time).toBeGreaterThanOrEqual(restart);
    } finally {
      await stopBrowser(browser);
    }
  });
});

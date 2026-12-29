/**
 * The age of a tab counts from when it was opened, also after Chrome has stopped the background,
 * suspended the tab, or was closed and started again. The details are covered in
 * tests/tab-times.test.js; this checks them in a real browser.
 */

import { test, expect, startBrowser, stopBrowser, getExtensionId } from './fixtures/extension.js';
import { send, startWebsite, openExtensionPage } from './fixtures/pages.js';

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

async function stopWorker(page) {
  const session = await page.context().newCDPSession(page);
  await session.send('ServiceWorker.enable');
  await session.send('ServiceWorker.stopAllWorkers');
  await session.detach();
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

test('tabs that Chrome opens again after a restart keep their age', async () => {
  test.setTimeout(60000);
  const { context, userDataDir } = await startBrowser();
  let browser = { context, userDataDir };
  try {
    let page = await openExtensionPage(context, await getExtensionId(context), 'test-page.html');
    for (const path of ['/a', '/b', '/c']) await openTab(page, path);
    await page.waitForTimeout(2500); // Until they are saved
    const before = await readCreationTimes(page);
    expect(Object.keys(before)).toEqual(['/a', '/b', '/c']);

    await context.close();
    browser = await startBrowser({ userDataDir, args: ['--restore-last-session'] });

    page = await openExtensionPage(browser.context, await getExtensionId(browser.context), 'test-page.html');
    expect(await readCreationTimes(page)).toEqual(before);
  } finally {
    await stopBrowser(browser);
  }
});

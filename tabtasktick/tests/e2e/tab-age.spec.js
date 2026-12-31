/**
 * The age of a tab counts from when it was opened, and its last use from when it was left, also after Chrome has stopped the background,
 * suspended the tab, or was closed and started again. The details are covered in
 * tests/tab-times.test.js; this checks them in a real browser.
 */

import { test, expect, startBrowser, stopBrowser, getExtensionId } from './fixtures/extension.js';
import { send, startWebsite, openExtensionPage, stopWorker } from './fixtures/pages.js';

let website;

test.beforeAll(async () => { website = await startWebsite(); });
test.afterAll(() => website.stop());

const openTab = (page, path) => page.evaluate(url => chrome.tabs.create({ url, active: false }), website.base + path);

/** A time of each open tab of the website, as a backup has it */
async function readTimes(page, property) {
  const { session } = await send(page, { action: 'exportData', options: { format: 'json' } });
  return Object.fromEntries(session.tabs
    .filter(tab => tab.url.startsWith(website.base))
    .map(tab => [tab.url.slice(website.base.length), Date.parse(tab[property])]));
}
const readCreationTimes = page => readTimes(page, 'createdAt');
const readLastUses = page => readTimes(page, 'lastAccessedAt');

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

test('a rule about inactive tabs leaves a tab alone that was in use until just now', async ({ testPage }) => {
  const rule = {
    id: 'inactive', name: 'Inactive', enabled: true, trigger: { type: 'manual' }, then: [{ action: 'close' }],
    when: { all: [
      { subject: 'url', operator: 'contains', value: website.base },
      { subject: 'active', operator: 'is', value: false },
      { subject: 'last_access', operator: 'gt', value: '4s' }
    ] }
  };
  await send(testPage, { action: 'addRule', rule });
  const readPaths = async () => Object.keys(await readCreationTimes(testPage)).sort();
  const opened = Date.now();
  await openTab(testPage, '/unused');
  const { id: read } = await openTab(testPage, '/read');
  await testPage.evaluate(id => chrome.tabs.update(id, { active: true }), read);
  await testPage.waitForTimeout(3000); // Until it is saved that this tab is in use
  await stopWorker(testPage); // Leaving the tab starts it again
  await testPage.waitForTimeout(Math.max(0, opened + 6000 - Date.now()));
  await testPage.bringToFront();

  await send(testPage, { action: 'executeRule', ruleId: 'inactive' });
  await expect.poll(readPaths).not.toContain('/unused');
  expect(await readPaths()).toContain('/read');

  await testPage.waitForTimeout(4500);
  await send(testPage, { action: 'executeRule', ruleId: 'inactive' });
  await expect.poll(readPaths).not.toContain('/read'); // Now it has not been used for long enough
});

test('a suspended tab keeps its age', async ({ testPage }) => {
  const { id } = await openTab(testPage, '/suspended');
  await expect.poll(() => testPage.evaluate(async tabId => (await chrome.tabs.get(tabId)).status, id)).toBe('complete');
  const before = await readCreationTimes(testPage);
  await testPage.waitForTimeout(1500);

  await testPage.evaluate(tabId => chrome.tabs.discard(tabId), id);
  await expect.poll(() => testPage.evaluate(async url => (await chrome.tabs.query({})).find(tab => tab.url === url)?.discarded, `${website.base}/suspended`)).toBe(true);

  expect(await readCreationTimes(testPage)).toEqual(before);
});

test('"Suspend Inactive" leaves tabs alone that were used in the last hour', async ({ context, testPage, extensionId }) => {
  const isLoaded = async () => (await chrome.tabs.query({})).every(tab => tab.status !== 'loading');
  await testPage.evaluate(async base => {
    const tabs = await chrome.tabs.query({});
    await chrome.tabs.remove(tabs.filter(tab => tab.url.startsWith(base)).map(tab => tab.id));
    for (const path of ['/unused/1', '/unused/2']) await chrome.tabs.create({ url: base + path, active: false });
    await chrome.tabs.create({ url: `${base}/pinned`, active: false, pinned: true });
    await chrome.windows.create({ url: [`${base}/other-window/1`, `${base}/other-window/2`], focused: false });
  }, website.base);
  await expect.poll(() => testPage.evaluate(isLoaded)).toBe(true);

  const popup = await openExtensionPage(context, extensionId, 'popup/popup.html');
  const button = popup.getByRole('button', { name: 'Suspend Inactive' });
  const readSuspended = () => popup.evaluate(async base => (await chrome.tabs.query({}))
    .filter(tab => tab.discarded && tab.url.startsWith(base)).map(tab => tab.url.slice(base.length)).sort(), website.base);
  await button.click();
  await expect(popup.locator('.notification')).toHaveText('No tabs to suspend. Only tabs that were not used for an hour are suspended.');
  expect(await readSuspended()).toEqual([]);

  // Two hours later. The test page is suspended as well
  const worker = context.serviceWorkers().at(-1);
  await worker.evaluate(() => {
    globalThis.realNow = Date.now;
    Date.now = () => globalThis.realNow() + 2 * 60 * 60 * 1000;
  });
  await button.click();
  await expect(popup.locator('.notification')).toHaveText(/^Suspended \d+ tabs that were not used for an hour$/);
  expect(await readSuspended()).toEqual(['/unused/1', '/unused/2']);
  await worker.evaluate(() => { Date.now = globalThis.realNow; });
  await popup.close();
});

test('how long a tab has played is known, also if the service worker was stopped meanwhile', async ({ context, testPage }) => {
  /** Plays a real tone in a new tab, without waiting for its end */
  async function play(path, ms) {
    const page = await context.newPage();
    await page.goto(website.base + path);
    await page.mouse.click(100, 100); // Chrome lets a page play once the user has clicked on it
    const end = page.evaluate(async duration => {
      const audio = new window.AudioContext();
      const tone = audio.createOscillator();
      tone.connect(audio.destination);
      tone.start();
      await new Promise(resolve => setTimeout(resolve, duration));
      await audio.close();
    }, ms);
    return { page, end };
  }
  /** Which pages of the website have played for more than so many seconds */
  const findPlayed = async seconds => {
    const when = { all: [{ subject: 'time_playing', operator: 'gt', value: `${seconds}s` }] };
    const rule = { id: 'played', name: 'Played', enabled: true, when, then: [{ type: 'close' }], trigger: { type: 'manual' } };
    const { affectedTabs } = await send(testPage, { action: 'previewRule', rule });
    return affectedTabs.map(tab => tab.url.replace(website.base, ''));
  };

  const video = await play('/video', 12000);
  const chat = await play('/chat', 1000);
  await chat.end;
  await testPage.waitForTimeout(1500);
  // Something else makes the service worker store everything: it does so by itself after 20 seconds
  await openTab(testPage, '/other');
  await testPage.waitForTimeout(3000);
  await stopWorker(testPage);
  await video.end;

  await expect.poll(() => findPlayed(11)).toEqual(['/video']);
  await testPage.waitForTimeout(2500); // Chrome says a little later that it is silent
  expect(await findPlayed(20)).toEqual([]);
  expect(await findPlayed(1)).toEqual(['/video']); // The sound of the chat was too short

  await video.page.goto(website.base.replace('127.0.0.1', 'localhost'));
  await expect.poll(() => findPlayed(1)).toEqual([]); // Another website
  await video.page.close();
  await chat.page.close();
});

test.describe('after a restart of Chrome', () => {
  const EIGHT_DAYS = 8 * 24 * 60 * 60 * 1000;

  /** Makes the tabs of the website look as if they had been opened eight days ago, and waits until that is saved */
  async function makeOld(page) {
    const ids = await page.evaluate(async base => (await chrome.tabs.query({})).filter(tab => tab.url.startsWith(base)).map(tab => tab.id), website.base);
    for (const tabId of ids) await send(page, { action: 'setTestTabTime', tabId, timeData: { created: Date.now() - EIGHT_DAYS } });
    await page.waitForTimeout(2500);
  }

  test('tabs that Chrome opens again keep their age and their last use', async () => {
    test.setTimeout(60000);
    let browser = await startBrowser();
    try {
      let page = await openExtensionPage(browser.context, await getExtensionId(browser.context), 'test-page.html');
      for (const path of ['/a', '/b', '/c']) await openTab(page, path);
      const { id } = (await page.evaluate(() => chrome.tabs.query({}))).find(tab => tab.url.endsWith('/a'));
      await page.evaluate(tabId => chrome.tabs.update(tabId, { active: true }), id);
      await page.waitForTimeout(2000);
      const left = Date.now();
      await page.bringToFront();
      await makeOld(page);
      const before = await readCreationTimes(page);
      const lastUse = (await readLastUses(page))['/a'];
      expect(Object.keys(before)).toEqual(['/a', '/b', '/c']);
      expect(lastUse).toBeGreaterThanOrEqual(left);

      await browser.context.close();
      browser = await startBrowser({ userDataDir: browser.userDataDir, args: ['--restore-last-session'] });

      page = await openExtensionPage(browser.context, await getExtensionId(browser.context), 'test-page.html');
      expect(await readCreationTimes(page)).toEqual(before);
      // Chrome counts tabs that were never in front as used now. That is no reason to close them
      expect((await readLastUses(page))['/a']).toBe(lastUse);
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

/**
 * The health report on the overview: what it suggests is what its buttons do, and "Undo" takes it
 * back. What it finds is covered in tests/health-report.test.js and tests/meeting-pages.test.js, and
 * taking back in all its details in tests/undo.test.js.
 */

import { test, expect, startBrowser, stopBrowser } from './fixtures/extension.js';
import { send, startWebsite, openDashboard, openExtensionPage, stopWorker } from './fixtures/pages.js';

let website;

test.beforeAll(async () => { website = await startWebsite(); });
test.afterAll(() => website.stop());

test.beforeEach(async ({ testPage }) => {
  await send(testPage, { action: 'clearAllData' });
});

/** Opens a window with these pages, one after another, and waits until they are loaded. The last one is active */
async function openWindow(page, paths) {
  const windowId = await page.evaluate(async ([first, ...others]) => {
    const { id } = await chrome.windows.create({ url: first, focused: false });
    for (const url of others) await chrome.tabs.create({ windowId: id, url, active: url === others.at(-1) });
    return id;
  }, paths.map(path => website.base + path));
  await expect.poll(() => page.evaluate(async id => (
    (await chrome.tabs.query({ windowId: id })).every(tab => tab.status === 'complete')
  ), windowId)).toBe(true);
  return windowId;
}

/** The websites in a window in their order, those in a group with its name. Chrome may have put the dashboard beside them */
const readWindow = (page, windowId) => page.evaluate(async ([id, base]) => {
  const names = new Map((await chrome.tabGroups.query({ windowId: id })).map(group => [group.id, group.title]));
  return (await chrome.tabs.query({ windowId: id }))
    .filter(tab => !tab.url.startsWith('chrome-extension:'))
    .map(tab => [tab.url.replace(base, ''), names.get(tab.groupId)].filter(Boolean).join(' in '));
}, [windowId, website.base]);


/** Playwright opens its next page in the window that was used last, so that one must not be closing */
async function closeWindow(page, windowId) {
  await page.bringToFront();
  await page.evaluate(id => chrome.windows.remove(id), windowId);
  await expect.poll(() => page.evaluate(async () => (await chrome.windows.getAll()).map(({ id }) => id))).not.toContain(windowId);
}

const readRules = async page => (await send(page, { action: 'getRules' })).map(({ name, enabled }) => [name, enabled]);
const getCard = (dashboard, id) => dashboard.locator(`.health-card[data-id="${id}"]`);

test('duplicates: the rule closes them, and "Undo" opens them again and takes the rule back', async ({ context, extensionId, testPage }) => {
  const windowId = await openWindow(testPage, ['/a', '/b', '/a', '/a', '/last']);
  const dashboard = await openDashboard(context, extensionId, 'overview');
  const card = getCard(dashboard, 'duplicates');
  await expect(card.locator('h2')).toHaveText('2 tabs are duplicates in the same window');
  await expect(card).toContainText('Closes 2 tabs now.');
  await card.getByRole('button', { name: 'Show which' }).click();
  await expect(card.locator('.closed-tab-title')).toHaveText(['/a', '/a']);

  await card.getByRole('button', { name: 'Turn on rule' }).click();
  await expect(card.locator('.health-status')).toHaveText('✓ Rule is on');
  await expect(card.locator('.health-next')).toContainText('Closed 2 duplicates. Undo brings everything back and turns the rule off.');
  expect(await readWindow(testPage, windowId)).toEqual(['/b', '/a', '/last']);
  expect(await readRules(testPage)).toEqual([['Close duplicates in the same window', true]]);

  // What the rules did, with the way to the list of closed tabs
  const week = dashboard.locator('.health-week li');
  await expect(week).toHaveText(/Close duplicates in the same window\s+closed 2 duplicates\s+Reopen…/);

  await stopWorker(testPage); // The user reads for a while
  await card.getByRole('button', { name: 'Undo' }).click();
  await expect(dashboard.locator('.notification')).toHaveText('Undone');
  expect(await readWindow(testPage, windowId)).toEqual(['/a', '/b', '/a', '/a', '/last']);
  expect(await readRules(testPage)).toEqual([]);
  await expect(card.getByRole('button', { name: 'Turn on rule' })).toBeVisible();
  await expect(week).toHaveCount(0);
  await dashboard.close();
  await closeWindow(testPage, windowId);
});

test('"Just this once" adds no rule, and it can be turned on afterwards', async ({ context, extensionId, testPage }) => {
  const windowId = await openWindow(testPage, ['/a', '/a', '/last']);
  const dashboard = await openDashboard(context, extensionId, 'overview');
  const card = getCard(dashboard, 'duplicates');
  await card.getByRole('button', { name: 'Just this once' }).click();
  await expect(card.locator('.health-status')).toHaveText('✓ Closed 1 duplicate');
  await expect(card.locator('.health-next')).toContainText('Want it to stay this way? The rule is still off.');
  expect(await readWindow(testPage, windowId)).toEqual(['/a', '/last']);
  expect(await readRules(testPage)).toEqual([]);
  await expect(dashboard.locator('.health-week')).toBeHidden(); // It was no rule of the user

  await card.getByRole('button', { name: 'Turn on rule' }).click();
  await expect(card.locator('.health-status')).toHaveText('✓ Rule is on');
  expect(await readRules(testPage)).toEqual([['Close duplicates in the same window', true]]);

  // One "Undo" for both
  await card.getByRole('button', { name: 'Undo' }).click();
  await expect(card.getByRole('button', { name: 'Just this once' })).toBeVisible();
  expect(await readWindow(testPage, windowId)).toEqual(['/a', '/a', '/last']);
  expect(await readRules(testPage)).toEqual([]);

  // The list of closed tabs says where it came from
  await card.getByRole('button', { name: 'Just this once' }).click();
  await expect(card.locator('.health-status')).toBeVisible();
  await dashboard.click('.nav-item[data-view="closed"]');
  await expect(dashboard.locator('.closed-group h3')).toHaveText('Tab health, just once: Close duplicates in the same window');
  await dashboard.close();
  await closeWindow(testPage, windowId);
});

test('single tabs can be opened again, and the rule leaves them alone', async ({ context, extensionId, testPage }) => {
  const windowId = await openWindow(testPage, ['/a', '/b', '/a', '/b', '/last']);
  const dashboard = await openDashboard(context, extensionId, 'overview');
  const card = getCard(dashboard, 'duplicates');
  await card.getByRole('button', { name: 'Turn on rule' }).click();
  await card.getByRole('button', { name: 'Show them, or reopen single ones' }).click();
  const row = card.locator('.closed-tab').filter({ hasText: '/a' });
  await row.getByRole('button', { name: 'Reopen' }).click();
  await expect(row).toContainText('Open again. The rule leaves it alone');
  await openWindow(testPage, ['/other']).then(id => closeWindow(testPage, id)); // Has the rule look again
  await testPage.waitForTimeout(3000);
  expect(await readWindow(testPage, windowId)).toEqual(['/a', '/a', '/b', '/last']);

  // "Undo" is about the rest
  await card.getByRole('button', { name: 'Undo' }).click();
  await expect(dashboard.locator('.notification')).toHaveText('Undone');
  expect(await readWindow(testPage, windowId)).toEqual(['/a', '/b', '/a', '/b', '/last']);
  await dashboard.close();
  await closeWindow(testPage, windowId);
});

test('groups: "Undo" puts every tab back where it was', async ({ context, extensionId, testPage }) => {
  const site = website.base.replace('127.0.0.1', 'localhost');
  const windowId = await openWindow(testPage, ['/a', '/b', '/c']);
  await testPage.evaluate(async ([id, url]) => {
    await chrome.tabs.create({ windowId: id, url: `${url}/x`, index: 1, active: false });
    await chrome.tabs.create({ windowId: id, url: `${url}/y`, index: 3, active: false });
  }, [windowId, site]);
  const before = ['/a', `${site}/x`, '/b', `${site}/y`, '/c'];
  await expect.poll(() => readWindow(testPage, windowId)).toEqual(before);
  const dashboard = await openDashboard(context, extensionId, 'overview');
  const card = getCard(dashboard, 'groups');
  await expect(card.locator('h2')).toHaveText('3 tabs can be sorted into 1 group');
  await card.getByRole('button', { name: 'Turn on rule' }).click();
  await expect(card.locator('.health-next')).toContainText('Grouped 3 tabs. Undo puts every tab back where it was and turns the rule off.');
  expect((await readWindow(testPage, windowId)).slice(0, 3)).toEqual(['/a in 127.0.0.1', '/b in 127.0.0.1', '/c in 127.0.0.1']);
  await card.getByRole('button', { name: 'Undo' }).click();
  await expect(card.getByRole('button', { name: 'Turn on rule' })).toBeVisible();
  expect(await readWindow(testPage, windowId)).toEqual(before);
  expect(await readRules(testPage)).toEqual([]);

  // The rule can be changed right away
  await card.getByRole('button', { name: 'Turn on rule' }).click();
  await card.getByRole('link', { name: 'Change it in Rules Engine' }).click();
  await expect(dashboard.locator('.rule-card')).toHaveCount(1);
  await dashboard.close();
  await closeWindow(testPage, windowId);
});

test('groups: a website that is open in two windows is one row, and gets a group in each', async ({ context, extensionId, testPage }) => {
  const windowIds = [await openWindow(testPage, ['/a', '/b', '/c']), await openWindow(testPage, ['/d', '/e'])];
  const dashboard = await openDashboard(context, extensionId, 'overview');
  const card = getCard(dashboard, 'groups');
  await expect(card.locator('h2')).toHaveText('5 tabs can be sorted into 2 groups');
  await card.getByRole('button', { name: 'Show which' }).click();
  await expect(card.locator('.closed-tab')).toHaveText(/^\s*127\.0\.0\.1\s+5 tabs · 2 windows\s*$/);

  await card.getByRole('button', { name: 'Just this once' }).click();
  await expect(card.locator('.health-status')).toHaveText('✓ Grouped 5 tabs');
  const groups = await testPage.evaluate(async () => (await chrome.tabGroups.query({})).map(({ title, windowId }) => [title, windowId]));
  expect(groups.sort(([, a], [, b]) => a - b)).toEqual(windowIds.map(id => ['127.0.0.1', id]));
  await dashboard.close();
  for (const id of windowIds) await closeWindow(testPage, id);
});

/** Makes all tabs of a window look unused since then, but the active one. Chrome says that they were just opened */
async function makeUnused(worker, windowId, unusedFor) {
  await worker.evaluate(([id, time]) => {
    const query = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = async options => (await query(options)).map(tab => (tab.windowId === id ? { ...tab, lastAccessed: time } : tab));
  }, [windowId, Date.now() - unusedFor]);
}

test('tabs that were not used for 30 days are closed, and can be opened again', async ({ context, extensionId, testPage, serviceWorkerPage }) => {
  const windowId = await openWindow(testPage, ['/just-left', '/old', '/older', '/last']); // A window starts with its first tab
  await makeUnused(serviceWorkerPage, windowId, 31 * 24 * 60 * 60 * 1000);
  const dashboard = await openDashboard(context, extensionId, 'overview');
  const card = getCard(dashboard, 'oldTabs');
  await expect(card.locator('h2')).toHaveText('2 tabs were not used for 30 days');
  await card.getByRole('button', { name: 'Show which' }).click();
  await expect(card.locator('.closed-tab-title')).toHaveText(['/old', '/older']);

  await card.getByRole('button', { name: 'Turn on rule' }).click();
  await expect(card.locator('.health-next')).toContainText('Closed 2 tabs. Undo brings everything back and turns the rule off.');
  expect(await readWindow(testPage, windowId)).toEqual(['/just-left', '/last']);
  expect(await readRules(testPage)).toEqual([['Close tabs unused for 30 days', true]]);
  await card.getByRole('button', { name: 'Undo' }).click();
  await expect(dashboard.locator('.notification')).toHaveText('Undone');
  expect(await readWindow(testPage, windowId)).toEqual(['/just-left', '/old', '/older', '/last']);
  expect(await readRules(testPage)).toEqual([]);
  await dashboard.close();
  await closeWindow(testPage, windowId);
});

test('leftover pages of Chrome are closed, and "Undo" opens all but the empty tab', async ({ context, extensionId, testPage, serviceWorkerPage }) => {
  const windowId = await openWindow(testPage, ['/last']);
  await testPage.evaluate(async id => {
    for (const url of ['chrome://downloads/', 'chrome://newtab/', 'chrome://settings/']) await chrome.tabs.create({ windowId: id, url, active: false });
  }, windowId);
  const pages = ['/last', 'chrome://downloads/', 'chrome://newtab/', 'chrome://settings/'];
  await expect.poll(() => readWindow(testPage, windowId)).toEqual(pages);
  await makeUnused(serviceWorkerPage, windowId, 60 * 60 * 1000);
  const dashboard = await openDashboard(context, extensionId, 'overview');
  const card = getCard(dashboard, 'chromePages');
  await expect(card.locator('h2')).toHaveText('3 Chrome pages were left open');

  await card.getByRole('button', { name: 'Turn on rule' }).click();
  await expect(card.locator('.health-next')).toContainText('Closed 3 tabs. Undo brings everything back, except empty tabs, and turns the rule off.');
  expect(await readWindow(testPage, windowId)).toEqual(['/last']);
  await card.getByRole('button', { name: 'Undo' }).click();
  await expect(dashboard.locator('.notification')).toHaveText('Undone');
  await expect.poll(() => readWindow(testPage, windowId)).toEqual(['/last', 'chrome://downloads/', 'chrome://settings/']);
  expect(await readRules(testPage)).toEqual([]);
  await dashboard.close();
  await closeWindow(testPage, windowId);
});

test('the number of the tab limit can be chosen, and suggestions can be hidden', async ({ context, extensionId, testPage }) => {
  await send(testPage, { action: 'addRule', rule: {
    name: 'Not too many', enabled: false, originalSampleId: 'limit_tabs', when: { all: [] }, then: [{ type: 'close' }], trigger: { type: 'immediate' },
    tabLimit: { count: 12, scope: 'all', onlyAsNeeded: true }, flags: { skipPinned: true, keepGroups: true }
  } });
  const windowId = await openWindow(testPage, Array.from({ length: 16 }, (_, i) => `/${i}`));
  const dashboard = await openDashboard(context, extensionId, 'overview');
  const card = getCard(dashboard, 'tabLimit');
  await expect(card).toContainText('You have this rule already, but it is switched off.');
  await expect(card.locator('.health-limit')).toContainText('12');
  await card.getByRole('button', { name: 'More tabs' }).click();
  await expect(card.locator('.health-limit')).toContainText('22');
  await expect(card).toContainText('Closes nothing now. You are below this limit.');
  await expect(card.getByRole('button', { name: 'More tabs' })).toBeFocused();
  await expect(card.getByRole('button', { name: 'Just this once' })).toBeDisabled();
  await card.getByRole('button', { name: 'More tabs' }).dblclick(); // Both clicks count
  await expect(card.locator('.health-limit')).toContainText('42');
  for (let i = 0; i < 3; i++) await card.getByRole('button', { name: 'Fewer tabs' }).click();
  await expect(card.locator('.health-limit')).toContainText('12');
  const count = Number(await card.locator('.health-count').textContent());
  expect(count).toBeGreaterThan(3);
  await card.getByRole('button', { name: 'Turn on rule' }).click();
  await expect(card.locator('.health-next')).toContainText(`Closed ${count} tabs.`);
  expect(await readRules(testPage)).toEqual([['Not too many', true]]);
  await card.getByRole('button', { name: 'Undo' }).click();
  await expect(card.getByRole('button', { name: 'Turn on rule' })).toBeVisible();
  expect(await readRules(testPage)).toEqual([['Not too many', false]]); // As before, and not deleted
  expect(await readWindow(testPage, windowId)).toHaveLength(16);

  await card.getByRole('button', { name: 'Hide' }).click();
  await expect(card).toHaveCount(0);
  await dashboard.reload();
  await dashboard.getByRole('button', { name: 'Show 1 hidden suggestion' }).click();
  await card.getByRole('button', { name: 'Suggest this again' }).click();
  await expect(card.getByRole('button', { name: 'Hide' })).toBeVisible();
  await dashboard.close();
  await closeWindow(testPage, windowId);
  await context.newPage(); // The rule has closed the empty tab that keeps the window of the tests open
});

test('"Group by Domain" can be undone in the dashboard and in the popup', async ({ context, extensionId }) => {
  for (const [path, button] of [['dashboard/dashboard.html#groups', '#groups #groupByDomainBtn'], ['popup/popup.html', '#groupByDomain']]) {
    const page = await openExtensionPage(context, extensionId, path);
    const windowId = await page.evaluate(async base => {
      const { id } = await chrome.windows.getCurrent();
      for (const url of [`${base}/a`, 'about:blank', `${base}/b`]) await chrome.tabs.create({ windowId: id, url, active: false });
      return id;
    }, website.base);
    await expect.poll(() => readWindow(page, windowId).then(pages => pages.filter(url => /^\/[ab]$/.test(url)))).toEqual(['/a', '/b']);
    const before = await readWindow(page, windowId);
    await page.click(button);
    await expect(page.locator('.notification')).toContainText('Undo');
    expect((await readWindow(page, windowId)).filter(url => url.endsWith(' in 127.0.0.1'))).toHaveLength(2);
    await page.locator('.notification').getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('.notification').last()).toHaveText('Undone');
    expect(await readWindow(page, windowId)).toEqual(before);
    await page.evaluate(async base => chrome.tabs.remove((await chrome.tabs.query({ url: `${base}/*` })).map(tab => tab.id)), website.base);
    await page.close();
  }
});

test('the overview opens once, after the installation', async () => {
  let browser = await startBrowser({ keepOverview: true });
  const findOverview = () => browser.context.pages().filter(page => page.url().endsWith('/dashboard/dashboard.html'));
  try {
    await expect.poll(() => findOverview().length).toBe(1);
    await expect(findOverview()[0].locator('h1:visible')).toHaveText('Tab health');
    await expect(findOverview()[0].locator('#healthIntro')).toContainText('there is nothing to tidy up right now');
    await browser.context.close();

    browser = await startBrowser({ userDataDir: browser.userDataDir });
    expect(findOverview()).toHaveLength(0);
  } finally {
    await stopBrowser(browser);
  }
});

/**
 * What websites can do to the extension, and what the extension tells them.
 *
 * tests/no-unescaped-html.test.js checks the code of all pages for text that could become HTML.
 * This checks the result in Chrome, with text that tries to break out in every way.
 */

import http from 'http';
import { test, expect } from './fixtures/extension.js';

/** Text that adds an element with the attribute data-injected if it is not escaped */
const HOSTILE = '\'"><b data-injected>x</b><img data-injected src=x>';

let server;
let base;
let requests; // Paths that the test website was asked for

test.beforeAll(async () => {
  server = http.createServer((request, response) => {
    requests.push(request.url);
    if (request.url.startsWith('/icon')) {
      response.setHeader('content-type', 'image/svg+xml');
      response.end('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>');
      return;
    }
    response.setHeader('content-type', 'text/html');
    const title = request.url === '/redirect' ? `<meta http-equiv="refresh" content="0;url=${base}/attacker">` : HOSTILE;
    response.end(`<link rel="icon" href="/icon${request.url}"><script>document.title = ${JSON.stringify(title)}</script>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.beforeEach(async ({ testPage }) => {
  requests = [];
  await clearEverything(testPage);
});

test.afterAll(() => {
  server.closeAllConnections();
  server.close();
});

async function send(page, message) {
  const response = await page.evaluate(m => chrome.runtime.sendMessage(m), message);
  expect(response.error).toBeUndefined();
  return response;
}

const clearEverything = page => send(page, { action: 'clearAllData' });

/** Opens pages of the test website and returns the tab IDs */
async function openTabs(page, paths) {
  const ids = [];
  for (const path of paths) {
    ids.push(await page.evaluate(async url => (await chrome.tabs.create({ url, active: false })).id, base + path));
  }
  const titles = () => page.evaluate(tabIds => Promise.all(tabIds.map(async id => (await chrome.tabs.get(id)).title)), ids);
  await expect.poll(async () => (await titles()).every(title => /^['<]/.test(title))).toBe(true);
  return ids;
}

const closeTabs = (page, ids) => page.evaluate(tabIds => chrome.tabs.remove(tabIds), ids);

const snooze = (page, tabIds) => send(page, { action: 'snoozeTabs', tabIds, minutes: 60, reason: HOSTILE });

/** Saves a collection with a folder, a tab and a task whose texts are all hostile */
async function addCollection(page) {
  const { collection } = await send(page, {
    action: 'createCollection',
    params: { name: HOSTILE, description: HOSTILE, icon: HOSTILE, color: `red; background-image: url(${base}/tracker)`, tags: [HOSTILE] }
  });
  const { folder } = await send(page, {
    action: 'createFolder', collectionId: collection.id, params: { name: HOSTILE, color: 'blue', position: 0 }
  });
  const { tab } = await send(page, {
    action: 'createTab', folderId: folder.id,
    params: { collectionId: collection.id, url: `${base}/saved`, title: HOSTILE, favicon: `${base}/tracker`, note: HOSTILE, position: 0 }
  });
  await send(page, {
    action: 'createTask',
    params: {
      summary: HOSTILE, notes: HOSTILE, tags: [HOSTILE], collectionId: collection.id, tabIds: [tab.id], priority: 'high', status: 'open',
      tabReferences: [{ url: 'https://wiki.intranet.example/secret', title: HOSTILE, favIconUrl: `${base}/tracker` }]
    }
  });
}

const addRule = page => send(page, {
  action: 'addRule',
  rule: {
    id: 'hostile', name: HOSTILE, enabled: true, trigger: { on_action: true }, flags: {},
    when: { all: [{ subject: 'title', operator: 'contains', value: HOSTILE }] },
    then: [{ type: 'group', name: HOSTILE }]
  }
});

async function openExtensionPage(context, extensionId, path) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/${path}`);
  return page;
}

/** The page shows the hostile text, as text */
async function expectHarmless(page) {
  await expect(page.getByText('data-injected').filter({ visible: true }).first()).toBeVisible();
  await expect(page.locator('[data-injected]')).toHaveCount(0);
}

test('a page title cannot send the dashboard to another website', async ({ testPage, context, extensionId }) => {
  const tabs = await openTabs(testPage, ['/redirect']);
  const dashboard = await openExtensionPage(context, extensionId, 'dashboard/dashboard.html');
  await dashboard.click('.nav-item[data-view="tabs"]');
  await expect(dashboard.locator('.tab-title', { hasText: 'http-equiv' })).toBeVisible();
  await dashboard.waitForTimeout(500);

  expect(dashboard.url()).toContain(`chrome-extension://${extensionId}/`);
  expect(requests).not.toContain('/attacker');
  await dashboard.close();
  await closeTabs(testPage, tabs);
});

test('texts from websites and imports stay text on every page', async ({ testPage, context, extensionId }) => {
  const [first, second, third] = await openTabs(testPage, ['/1', '/2', '/3']);
  await testPage.evaluate(async ([tabId, title]) => {
    await chrome.tabGroups.update(await chrome.tabs.group({ tabIds: [tabId] }), { title });
  }, [first, HOSTILE]);
  await snooze(testPage, [third]);
  await addCollection(testPage);
  await addRule(testPage);

  const dashboard = await openExtensionPage(context, extensionId, 'dashboard/dashboard.html');
  for (const view of ['tabs', 'groups', 'snoozed', 'collections', 'tasks', 'rules']) {
    await test.step(`dashboard: ${view}`, async () => {
      await dashboard.click(`.nav-item[data-view="${view}"]`);
      await expectHarmless(dashboard.locator(`#${view}`));
    });
  }
  await dashboard.close();

  const popup = await openExtensionPage(context, extensionId, 'popup/popup.html');
  await expectHarmless(popup);
  await popup.close();

  const panel = await openExtensionPage(context, extensionId, 'sidepanel/panel.html');
  await expectHarmless(panel);
  await panel.click('[data-action="view-details"]');
  await expectHarmless(panel.locator('.collection-detail, .task-card-detail').first());
  await panel.click('#view-tasks-btn');
  await expectHarmless(panel.locator('#tasks-view'));
  await panel.close();

  await closeTabs(testPage, [first, second]);
});

test('showing lists asks no website for anything', async ({ testPage, context, extensionId }) => {
  await snooze(testPage, await openTabs(testPage, ['/snoozed']));
  await addCollection(testPage);
  await testPage.waitForTimeout(500);
  requests = [];

  const outside = [];
  const note = request => { if (!/^(chrome-extension|data|blob):/.test(request.url())) outside.push(request.url()); };
  context.on('request', note);

  const panel = await openExtensionPage(context, extensionId, 'sidepanel/panel.html');
  await panel.click('#view-tasks-btn');
  await expect(panel.locator('#tasks-view .task-card').first()).toBeVisible();
  const dashboard = await openExtensionPage(context, extensionId, 'dashboard/dashboard.html');
  for (const view of ['snoozed', 'collections', 'tasks']) {
    await dashboard.click(`.nav-item[data-view="${view}"]`);
    await dashboard.waitForTimeout(400);
  }

  context.off('request', note);
  expect(outside).toEqual([]);
  expect(requests).toEqual([]);
  await panel.close();
  await dashboard.close();
});

test('snoozed tabs keep the icon of their page', async ({ testPage, context, extensionId }) => {
  // Chrome answers for every page: compare with the globe that stands for an unknown one
  const isGlobe = (page, src) => page.evaluate(async address => {
    const read = async url => (await (await fetch(url)).blob()).text();
    const unknown = new URL(address);
    unknown.searchParams.set('pageUrl', 'https://never-visited.example/');
    return await read(address) === await read(unknown.href);
  }, src);

  const ids = await openTabs(testPage, ['/with-icon']);
  // Chrome stores the icon some time after the page has loaded
  const stored = `chrome-extension://${extensionId}/_favicon/?${new URLSearchParams({ pageUrl: `${base}/with-icon`, size: 32 })}`;
  await expect.poll(() => isGlobe(testPage, stored)).toBe(false);
  await snooze(testPage, ids);

  const dashboard = await openExtensionPage(context, extensionId, 'dashboard/dashboard.html');
  await dashboard.click('.nav-item[data-view="snoozed"]');
  const icon = await dashboard.locator('#snoozed .tab-favicon').evaluate(({ src, naturalWidth }) => ({ src, naturalWidth }));
  expect(icon.naturalWidth).toBe(32);
  expect(await isGlobe(dashboard, icon.src)).toBe(false);
  await dashboard.close();
});

test('"Clear All Data" leaves nothing behind', async ({ testPage, context, extensionId }) => {
  const [open, snoozed] = await openTabs(testPage, ['/open', '/snoozed']);
  await snooze(testPage, [snoozed]);
  await addCollection(testPage);
  await addRule(testPage);
  await send(testPage, { action: 'updateSettings', settings: { skipPinnedByDefault: false } });
  await send(testPage, { action: 'enableScheduledExports', config: { frequency: 'daily', time: '02:00', retention: 3 } });

  const options = await openExtensionPage(context, extensionId, 'options/options.html');
  const question = new Promise(resolve => options.once('dialog', dialog => {
    resolve(dialog.message());
    dialog.accept();
  }));
  await options.locator('.nav-tab').last().waitFor();
  for (const tab of await options.locator('.nav-tab').all()) {
    if (await options.locator('#clearStorage').isVisible()) break;
    await tab.click();
  }
  await options.click('#clearStorage');
  expect(await question).toContain('collections');
  await expect(options.getByText('All data cleared successfully')).toBeVisible();
  await options.close();

  // The next snooze must not bring back anything that a service still had in memory
  await snooze(testPage, [open]);

  const left = await testPage.evaluate(async () => {
    const ask = action => chrome.runtime.sendMessage({ action });
    return {
      collections: (await ask('getCollections')).collections.length,
      tasks: (await ask('getTasks')).tasks.length,
      rules: (await ask('getRules')).length,
      skipPinnedByDefault: (await ask('getSettings')).settings.skipPinnedByDefault,
      snoozed: (await chrome.storage.local.get('snoozedTabs')).snoozedTabs.map(tab => new URL(tab.url).pathname),
      alarms: (await chrome.alarms.getAll()).map(alarm => alarm.name).filter(name => !name.startsWith('snooze_'))
    };
  });
  expect(left).toEqual({ collections: 0, tasks: 0, rules: 0, skipPinnedByDefault: true, snoozed: ['/open'], alarms: [] });
});

test('websites cannot see that the extension is installed', async ({ context, extensionId }) => {
  const website = await context.newPage();
  await website.goto(`${base}/site`);

  for (const path of ['manifest.json', 'services/utils/db.js', 'icons/icon-16.png', 'test-page.html']) {
    const answer = await website.evaluate(url => fetch(url).then(response => response.status, () => 'refused'), `chrome-extension://${extensionId}/${path}`);
    expect(answer, path).toBe('refused');
  }
  await website.close();
});

test('the extension has no access to the content of websites', async ({ testPage }) => {
  const { origins } = await testPage.evaluate(() => chrome.permissions.getAll());
  expect(origins).toEqual([]);
});

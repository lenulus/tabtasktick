/**
 * Saving windows and creating tasks from the side panel and the right-click dialogs, and what is
 * left of an open collection after a restart of Chrome.
 */

import { test, expect, startBrowser, stopBrowser, getExtensionId } from './fixtures/extension.js';
import { send, openDashboard, openExtensionPage, startWebsite } from './fixtures/pages.js';

let website, base;
test.beforeAll(async () => { website = await startWebsite(); ({ base } = website); });
test.afterAll(() => website.stop());

const readCollections = async page => (await send(page, { action: 'getCollections' })).collections;
const readTasks = async page => (await send(page, { action: 'getTasks' })).tasks;
const openPanel = (context, extensionId) => openExtensionPage(context, extensionId, 'sidepanel/panel.html');

const openTab = (page, path) => page.evaluate(async url => {
  const tab = await chrome.tabs.create({ url, active: false });
  for (let i = 0; i < 100 && (await chrome.tabs.get(tab.id)).status !== 'complete'; i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return chrome.tabs.get(tab.id);
}, base + path);

/** Opens a dialog the way the right-click menu does */
function openDialog(context, extensionId, name, tab) {
  const params = new URLSearchParams({ tabId: tab.id, url: tab.url, title: tab.title });
  return openExtensionPage(context, extensionId, `lib/modals/${name}.html?${params}`);
}

test.beforeEach(async ({ testPage }) => {
  await send(testPage, { action: 'clearAllData' });
  await testPage.evaluate(async base => {
    await chrome.tabs.remove((await chrome.tabs.query({ url: `${base}/*` })).map(tab => tab.id));
  }, base);
});

test('"Add to Collection" can create the first collection, and adds the tab once', async ({ testPage, context, extensionId }) => {
  const tab = await openTab(testPage, '/recipe');
  let dialog = await openDialog(context, extensionId, 'collection-selector', tab);
  await dialog.locator('.new-collection').click();
  await dialog.fill('#new-collection-name', 'Cooking');
  await dialog.dblclick('#create-new-btn');
  await expect.poll(async () => (await readCollections(testPage)).map(({ name }) => name)).toEqual(['Cooking']);
  await dialog.close();

  const [{ id }] = await readCollections(testPage);
  dialog = await openDialog(context, extensionId, 'collection-selector', await openTab(testPage, '/other'));
  await dialog.getByText('Cooking').dblclick();
  await testPage.waitForTimeout(500);
  const { collection } = await send(testPage, { action: 'getCompleteCollection', id });
  expect(collection.tabs.map(({ url }) => url.replace(base, '')).sort()).toEqual(['/other', '/recipe']);
  await dialog.close();
});

test('"Create Task for This Tab" links the tab, and others of a collection', async ({ testPage, context, extensionId }) => {
  const { collection } = await send(testPage, { action: 'createCollection', params: { name: 'Bugs' } });
  await send(testPage, { action: 'createTab', params: { collectionId: collection.id, url: `${base}/spec`, title: 'Spec', position: 0 } }); // In no folder
  const tab = await openTab(testPage, '/bug');

  let dialog = await openDialog(context, extensionId, 'task-modal', tab);
  await expect(dialog.getByLabel('This tab: /bug')).toBeChecked();
  await dialog.selectOption('#collection', collection.id);
  await dialog.getByLabel('Spec').check();
  await dialog.dblclick('#create-btn');
  await expect.poll(async () => (await readTasks(testPage)).length).toBe(1);
  const [task] = await readTasks(testPage);
  expect(task.tabReferences).toMatchObject([
    { chromeTabId: tab.id, url: `${base}/bug`, title: '/bug' },
    { url: `${base}/spec`, title: 'Spec' }
  ]);
  await dialog.close();

  // "Open" shows the tab that is open, and opens the other one
  await send(testPage, { action: 'openTaskTabs', taskId: task.id });
  await expect.poll(() => testPage.evaluate(async base =>
    (await chrome.tabs.query({ url: `${base}/*` })).map(({ url }) => url.replace(base, '')).sort(), base)).toEqual(['/bug', '/spec']);

  // The tab does not have to be linked
  dialog = await openDialog(context, extensionId, 'task-modal', tab);
  await dialog.getByLabel('This tab: /bug').uncheck();
  await dialog.click('#create-btn');
  await expect.poll(async () => (await readTasks(testPage)).map(({ tabReferences }) => tabReferences.length).sort()).toEqual([0, 2]);
  await dialog.close();
});

test('a double click saves a window or a task once, in the side panel and on the dashboard', async ({ testPage, context, extensionId }) => {
  await openTab(testPage, '/page');
  const panel = await openPanel(context, extensionId);
  await panel.click('#save-window-btn');
  await panel.fill('#collection-name', 'Twice?');
  await panel.dblclick('#save-window-form [type="submit"]');
  await expect(panel.locator('.collection-name-large')).toContainText('Twice?');
  await panel.waitForTimeout(500);
  expect(await readCollections(testPage)).toHaveLength(1);

  // The details know when the collection was created
  await expect(panel.locator('.collection-metadata .meta-value').first()).toContainText(String(new Date().getFullYear()));

  await panel.click('#view-tasks-btn');
  await panel.click('#create-task-btn');
  await panel.fill('#new-task-summary', 'Task of the panel');
  await panel.dblclick('#create-task-form [type="submit"]');
  await expect(panel.locator('#modal-container')).toBeHidden();
  await panel.close();

  const dashboard = await openDashboard(context, extensionId, 'tasks');
  await dashboard.keyboard.press('n');
  await dashboard.fill('#taskDetailSummary', 'Task of the dashboard');
  await dashboard.dblclick('#saveTaskDetailBtn');
  await expect(dashboard.locator('#taskDetailModal')).toBeHidden();
  await dashboard.waitForTimeout(500);
  expect((await readTasks(testPage)).map(({ summary }) => summary).sort()).toEqual(['Task of the dashboard', 'Task of the panel']);

  await dashboard.click('.nav-item[data-view="collections"]');
  await dashboard.dblclick('#saveCurrentWindow');
  await expect.poll(async () => (await readCollections(testPage)).length).toBe(2);
  await dashboard.waitForTimeout(500);
  expect(await readCollections(testPage)).toHaveLength(2);
  await dashboard.close();
});

test('tasks are the same in the details of a collection and in the list of tasks', async ({ testPage, context, extensionId }) => {
  const { collection } = await send(testPage, { action: 'createCollection', params: { name: 'Move' } });
  const panel = await openPanel(context, extensionId);
  await panel.click(`.collection-card[data-collection-id="${collection.id}"] [data-action="view-details"]`);
  await panel.click('[data-action="create-task"]');
  await panel.fill('#task-summary', 'Call the landlord');
  await panel.locator('#modal-container .btn-primary').dblclick();
  await expect(panel.locator('.tasks-section')).toContainText('Call the landlord');

  await panel.click('#view-tasks-btn');
  await expect(panel.locator('.task-card')).toHaveCount(1);
  await expect(panel.locator('.task-card')).toContainText('Call the landlord');

  const [task] = await readTasks(testPage);
  await send(testPage, { action: 'updateTask', id: task.id, updates: { summary: 'Call the owner' } });
  await panel.click('#view-collections-btn');
  await expect(panel.locator('.tasks-section')).toContainText('Call the owner');
  await panel.close();
});

test('after a restart of Chrome, a window belongs to its collection again', async () => {
  test.setTimeout(60000);
  let browser = await startBrowser();
  const open = async () => openExtensionPage(browser.context, await getExtensionId(browser.context), 'test-page.html');
  try {
    let page = await open();
    const windowId = await page.evaluate(async base => (await chrome.windows.create({ url: ['/a', '/b', '/c'].map(path => base + path) })).id, base);
    await expect.poll(() => page.evaluate(async id => (await chrome.tabs.query({ windowId: id })).every(tab => tab.status === 'complete'), windowId)).toBe(true);
    const { collection: { id } } = await send(page, { action: 'captureWindow', windowId, metadata: { name: 'Research' } });
    const { collection: { tabs } } = await send(page, { action: 'getCompleteCollection', id });
    await send(page, { action: 'updateTab', tabId: tabs[1].id, updates: { note: 'Chapter 2' } });
    await page.waitForTimeout(3500); // Until Chrome has saved the session

    await browser.context.close();
    browser = await startBrowser({ userDataDir: browser.userDataDir, args: ['--restore-last-session'] });
    page = await open();

    const read = async () => (await send(page, { action: 'getCompleteCollection', id })).collection;
    await expect.poll(async () => (await read()).isActive).toBe(true);
    const restored = await page.evaluate(async url => (await chrome.tabs.query({ url }))[0], `${base}/a`);
    expect((await read()).windowId).toBe(restored.windowId);

    // Later changes are saved, notes are still there, and "Open" does not open it twice
    await page.evaluate(params => chrome.tabs.create(params), { windowId: restored.windowId, url: `${base}/new`, active: false });
    await expect.poll(async () => (await read()).tabs.map(({ url }) => url.replace(base, '')).sort(), { timeout: 10000 })
      .toEqual(expect.arrayContaining(['/a', '/b', '/c', '/new']));
    expect((await read()).tabs.filter(tab => tab.note)).toMatchObject([{ url: `${base}/b`, note: 'Chapter 2' }]);
    expect(await send(page, { action: 'restoreCollection', collectionId: id })).toMatchObject({ alreadyOpen: true });
  } finally {
    await stopBrowser(browser);
  }
});

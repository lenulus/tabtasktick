/**
 * Everyday actions in the dashboard, side panel, options page and right-click dialogs do what
 * they say, and save what the user entered.
 */

import http from 'http';
import { Buffer } from 'buffer';
import { test, expect } from './fixtures/extension.js';

let server;
let base;

test.beforeAll(async () => {
  server = http.createServer((request, response) => {
    if (request.url === '/never-answers') return;
    response.setHeader('content-type', 'text/html');
    response.end(`<title>${request.url}</title>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.beforeEach(async ({ testPage }) => {
  await send(testPage, { action: 'clearAllData' });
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

const addTask = async (page, params) => (await send(page, { action: 'createTask', params: { summary: 'Task', ...params } })).task;
const readTask = async (page, id) => (await send(page, { action: 'getTask', id })).task;

async function openExtensionPage(context, extensionId, path) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/${path}`);
  return page;
}

async function openDashboard(context, extensionId, view) {
  const page = await openExtensionPage(context, extensionId, 'dashboard/dashboard.html');
  await page.waitForLoadState('load');
  await page.click(`.nav-item[data-view="${view}"]`);
  return page;
}

/** Counts how often a page asks the background to do something */
const countMessages = (page, action) => page.evaluate(name => {
  const original = chrome.runtime.sendMessage;
  window.messageCount = 0;
  chrome.runtime.sendMessage = (message, ...rest) => {
    if (message.action === name) window.messageCount++;
    return original.call(chrome.runtime, message, ...rest);
  };
}, action);

/** Reads and resets the number of messages, once no more come in */
async function takeMessageCount(page) {
  await page.waitForTimeout(600);
  return page.evaluate(() => {
    const count = window.messageCount;
    window.messageCount = 0;
    return count;
  });
}

/** The pages of the test website that are open */
const openPaths = page => page.evaluate(async prefix =>
  (await chrome.tabs.query({})).map(tab => tab.url || tab.pendingUrl).filter(url => url.startsWith(prefix)).map(url => url.slice(prefix.length)), base);

test.describe('Tasks', () => {
  test('editing a task on the dashboard keeps the due date and the linked tabs', async ({ testPage, context, extensionId }) => {
    const { collection } = await send(testPage, { action: 'createCollection', params: { name: 'Work' } });
    const { folder } = await send(testPage, { action: 'createFolder', collectionId: collection.id, params: { name: 'Docs', color: 'blue', position: 0 } });
    const { tab } = await send(testPage, { action: 'createTab', folderId: folder.id, params: { collectionId: collection.id, url: `${base}/linked`, title: 'Linked', position: 0 } });

    // As the side panel saves it
    const task = await addTask(testPage, { collectionId: collection.id, tabIds: [tab.id], dueDate: Date.UTC(2030, 4, 17) });

    const dashboard = await openDashboard(context, extensionId, 'tasks');
    await dashboard.click(`.kanban-card[data-task-id="${task.id}"] .kanban-card-title`);
    await expect(dashboard.locator('#taskDetailDueDate')).toHaveValue('2030-05-17');
    await dashboard.fill('#taskDetailSummary', 'Renamed');
    await dashboard.click('#saveTaskDetailBtn');
    await expect(dashboard.locator('.kanban-card-title', { hasText: 'Renamed' })).toBeVisible();

    expect(await readTask(testPage, task.id)).toMatchObject({ summary: 'Renamed', dueDate: Date.UTC(2030, 4, 17), tabIds: [tab.id] });
    await dashboard.close();
  });

  test('a due date is the same day everywhere, wherever it was entered', async ({ testPage, context, extensionId }) => {
    const task = await addTask(testPage, {});
    const dashboard = await openDashboard(context, extensionId, 'tasks');
    await dashboard.click(`.kanban-card[data-task-id="${task.id}"] .kanban-card-title`);
    await dashboard.fill('#taskDetailDueDate', '2030-05-17');
    await dashboard.click('#saveTaskDetailBtn');
    await expect(dashboard.locator('.kanban-card .due-date')).toHaveText(/17/);

    await dashboard.click('#tasksViewList');
    await expect(dashboard.locator('.task-row .col-due-date')).toHaveText(/17/);
    await dashboard.dblclick('.task-row .col-due-date');
    await dashboard.fill('.task-row .col-due-date input', '2030-06-18');
    await dashboard.press('.task-row .col-due-date input', 'Enter');
    await expect(dashboard.locator('.task-row .col-due-date')).toHaveText(/18/);
    await dashboard.close();

    const panel = await openExtensionPage(context, extensionId, 'sidepanel/panel.html');
    await panel.click('#view-tasks-btn');
    await expect(panel.locator('.task-due-date')).toHaveText(/18/);
    await panel.close();
    expect((await readTask(testPage, task.id)).dueDate).toBe(Date.UTC(2030, 5, 18));
  });

  test('saving a task again and again loads the tasks once each time', async ({ testPage, context, extensionId }) => {
    const task = await addTask(testPage, {});
    const dashboard = await openDashboard(context, extensionId, 'tasks');
    await dashboard.click('#tasksViewList');
    await dashboard.waitForSelector('.task-row');
    await dashboard.click('#tasksViewKanban');
    await dashboard.waitForSelector('.kanban-card');
    await countMessages(dashboard, 'getTasks');

    const counts = [];
    for (let i = 1; i <= 4; i++) {
      await dashboard.click(`.kanban-card[data-task-id="${task.id}"] .kanban-card-title`);
      await dashboard.fill('#taskDetailSummary', `Edit ${i}`);
      await dashboard.click('#saveTaskDetailBtn');
      await expect(dashboard.locator('.kanban-card-title', { hasText: `Edit ${i}` })).toBeVisible();
      counts.push(await takeMessageCount(dashboard));
    }

    expect(counts).toEqual([1, 1, 1, 1]);
    await dashboard.close();
  });

  test('an action in the list runs once, also after the list was loaded several times', async ({ testPage, context, extensionId }) => {
    await addTask(testPage, { summary: 'Keep' });
    const task = await addTask(testPage, { summary: 'Remove' });
    const dashboard = await openDashboard(context, extensionId, 'tasks');
    await dashboard.click('#tasksViewList');
    await dashboard.waitForSelector('.task-row');
    for (let i = 0; i < 3; i++) await dashboard.click('th[data-sort="alpha"]');
    await dashboard.waitForTimeout(500);

    let questions = 0;
    dashboard.on('dialog', dialog => {
      questions++;
      dialog.accept();
    });
    await countMessages(dashboard, 'deleteTask');
    await dashboard.click(`.task-row[data-task-id="${task.id}"] [data-action="delete"]`);
    await expect(dashboard.locator('.task-row')).toHaveCount(1);

    expect(await takeMessageCount(dashboard)).toBe(1);
    expect(questions).toBe(1);
    await dashboard.close();
  });

  test('tasks that are selected in the list can be changed and deleted together', async ({ testPage, context, extensionId }) => {
    const ids = [];
    for (const summary of ['One', 'Two', 'Three']) ids.push((await addTask(testPage, { summary })).id);
    const readStatus = async () => (await send(testPage, { action: 'getTasks' })).tasks.map(task => `${task.summary} ${task.status}`).sort();

    const dashboard = await openDashboard(context, extensionId, 'tasks');
    await dashboard.click('#tasksViewList');
    const bar = dashboard.locator('#tasksBulkBar');
    await dashboard.locator('.task-row', { hasText: 'One' }).locator('.task-checkbox').check();
    await dashboard.locator('.task-row', { hasText: 'Two' }).locator('.task-checkbox').check();
    await expect(bar.locator('.bulk-count')).toContainText('2');

    dashboard.once('dialog', question => question.accept('active'));
    await bar.locator('[data-action="changeStatus"]').click();
    await expect.poll(readStatus).toEqual(['One active', 'Three open', 'Two active']);
    await expect(bar).toBeHidden(); // The list was loaded again, with nothing selected

    await dashboard.locator('.task-row', { hasText: 'One' }).locator('.task-checkbox').check();
    await bar.locator('#tasksSelectAll').click();
    await expect(bar.locator('.bulk-count')).toContainText('3');
    await bar.locator('#tasksClearSelection').click();
    await expect(bar).toBeHidden();

    await dashboard.locator('.task-row', { hasText: 'Three' }).locator('.task-checkbox').check();
    dashboard.once('dialog', question => question.accept());
    await bar.locator('[data-action="delete"]').click();
    await expect.poll(readStatus).toEqual(['One active', 'Two active']);
    await dashboard.close();
  });
});

test.describe('Collections', () => {
  test('"Import" asks for a file, and the checkbox on the backup page does not', async ({ testPage, context, extensionId }) => {
    await send(testPage, { action: 'createCollection', params: { name: 'Work' } });
    const dashboard = await openDashboard(context, extensionId, 'collections');
    const file = { version: '1.0', collections: [{ name: 'Travel', folders: [{ name: 'F', tabs: [{ url: `${base}/a`, title: 'A' }] }], tasks: [{ summary: 'Book', dueDate: '2030-05-17' }] }] };

    const [chooser] = await Promise.all([
      dashboard.waitForEvent('filechooser', { timeout: 5000 }),
      dashboard.locator('.collections-header, #collectionsContainer').getByRole('button', { name: 'Import' }).first().click()
    ]);
    await chooser.setFiles({ name: 'collections.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
    await expect(dashboard.locator('.collection-card', { hasText: 'Travel' })).toBeVisible();
    const [task] = (await send(testPage, { action: 'getTasks' })).tasks;
    expect(task).toMatchObject({ summary: 'Book', dueDate: Date.UTC(2030, 4, 17) });

    let asked = 0;
    dashboard.on('filechooser', () => asked++);
    await dashboard.click('.nav-item[data-view="export-import"]');
    await dashboard.locator('#importCollections').dispatchEvent('click');
    await dashboard.waitForTimeout(500);
    expect(asked).toBe(0);
    await dashboard.close();
  });
});

test.describe('Options', () => {
  test('shows the stored settings, and resets them', async ({ testPage, context, extensionId }) => {
    await send(testPage, { action: 'updateSettings', settings: { skipPinnedByDefault: false, tabRestorationMode: 'current' } });
    await testPage.evaluate(() => chrome.storage.local.set({ developerMode: true, developerLogLevel: 0 }));

    const options = await openExtensionPage(context, extensionId, 'options/options.html');
    await expect(options.locator('#tabRestorationMode')).toHaveValue('current');
    await expect(options.locator('#skipPinnedByDefault')).not.toBeChecked();

    options.once('dialog', dialog => dialog.accept());
    await options.evaluate(() => document.getElementById('resetSettings').click());
    await expect(options.locator('#tabRestorationMode')).toHaveValue('original');
    await expect(options.locator('#skipPinnedByDefault')).toBeChecked();
    await expect(options.locator('#developerMode')).not.toBeChecked();
    await options.close();

    const { settings } = await send(testPage, { action: 'getSettings' });
    expect(settings.skipPinnedByDefault).toBe(true);
    expect(await testPage.evaluate(() => chrome.storage.local.get(['developerMode', 'developerLogLevel']))).toEqual({});
  });
});

test.describe('All Tabs', () => {
  test('a page that does not load is shown, and so are all others', async ({ testPage, context, extensionId }) => {
    const windowId = await testPage.evaluate(async urls => (await chrome.windows.create({ url: urls, focused: false })).id,
      [`${base}/first`, `${base}/never-answers`, `${base}/last`]);
    await expect.poll(() => testPage.evaluate(async id => (await chrome.tabs.query({ windowId: id })).filter(tab => tab.status === 'complete').length, windowId)).toBe(2);
    const total = await testPage.evaluate(async () => (await chrome.tabs.query({})).length);

    const dashboard = await openDashboard(context, extensionId, 'tabs');
    await expect(dashboard.locator('.tab-card')).toHaveCount(total + 1); // The dashboard itself
    await expect(dashboard.locator('.tab-card', { hasText: '/last' })).toBeVisible();

    // Sorting and the tree handle it as well
    await dashboard.selectOption('#sortTabs', 'domain');
    await expect(dashboard.locator('.tab-card')).toHaveCount(total + 1);
    await dashboard.click('.view-toggle-btn[data-view="tree"]');
    await expect(dashboard.locator('.tree-tab')).toHaveCount(total + 1);
    await dashboard.click('.view-toggle-btn[data-view="grid"]');

    await dashboard.close();
    await testPage.evaluate(id => chrome.windows.remove(id), windowId);
  });

  test('closing more than 50 tabs ends with a usable page', async ({ testPage, context, extensionId }) => {
    const paths = Array.from({ length: 51 }, (_, i) => `/bulk-${i}`);
    await testPage.evaluate(urls => chrome.windows.create({ url: urls, focused: false }), paths.map(path => base + path));
    await expect.poll(async () => (await openPaths(testPage)).length).toBe(51);

    const dashboard = await openDashboard(context, extensionId, 'tabs');
    await dashboard.fill('#searchTabs', '/bulk-');
    await expect(dashboard.locator('.tab-card')).toHaveCount(51);
    await dashboard.evaluate(() => document.querySelectorAll('.tab-card .tab-checkbox').forEach(checkbox => checkbox.click()));
    await dashboard.click('.bulk-toolbar .bulk-action-btn[data-action="close"]');
    await dashboard.click('#confirmProceed');

    await expect.poll(async () => (await openPaths(testPage)).length).toBe(0);
    await expect(dashboard.locator('.progress-overlay').filter({ visible: true })).toHaveCount(0);
    await dashboard.click('.nav-item[data-view="groups"]', { timeout: 3000 });
    await dashboard.close();
  });
});

test.describe('Side panel', () => {
  test('a search without results does not remove the lists', async ({ testPage, context, extensionId }) => {
    await send(testPage, { action: 'createCollection', params: { name: 'Work' } });
    await addTask(testPage, { summary: 'Call back' });
    const panel = await openExtensionPage(context, extensionId, 'sidepanel/panel.html');

    for (const [button, item] of [['#view-collections-btn', '.collection-card'], ['#view-tasks-btn', '.task-card']]) {
      await panel.click(button);
      await expect(panel.locator(item)).toBeVisible();
      await panel.fill('#global-search', 'zzz');
      await expect(panel.getByText('"zzz"').filter({ visible: true })).toBeVisible();
      await expect(panel.locator(item)).toHaveCount(0);
      await panel.fill('#global-search', '');
      await expect(panel.locator(item)).toBeVisible();
    }
    await panel.close();
  });
});

test.describe('Right-click dialogs', () => {
  const TITLE = '50% off & 100%25 "new"';

  /** Opens a dialog the way the right-click menu does */
  const openDialog = (context, extensionId, name, tab) => openExtensionPage(context, extensionId,
    `lib/modals/${name}.html?${new URLSearchParams({ summary: tab.title, tabId: tab.id, url: tab.url, title: tab.title })}`);

  test('"Add Note to Tab" saves the note', async ({ testPage, context, extensionId }) => {
    const windowId = await testPage.evaluate(async url => (await chrome.windows.create({ url, focused: false })).id, `${base}/noted`);
    await expect.poll(() => testPage.evaluate(async id => (await chrome.tabs.query({ windowId: id }))[0].status, windowId)).toBe('complete');
    const { collection } = await send(testPage, { action: 'captureWindow', windowId, metadata: { name: 'Notes' } });
    const [tab] = await testPage.evaluate(id => chrome.tabs.query({ windowId: id }), windowId);
    const readNote = async () => (await send(testPage, { action: 'getCompleteCollection', id: collection.id })).collection.tabs[0].note;

    const dialog = await openDialog(context, extensionId, 'note-modal', { ...tab, title: TITLE });
    dialog.on('dialog', question => question.accept());
    await dialog.fill('#note-textarea', 'Read this first');
    await dialog.click('#save-btn');
    await expect.poll(readNote).toBe('Read this first');

    const again = await openDialog(context, extensionId, 'note-modal', tab);
    await expect(again.locator('#note-textarea')).toHaveValue('Read this first');
    await again.close();
    await testPage.evaluate(id => chrome.windows.remove(id), windowId);
  });

  test('"Create Task for Tab" and "Add to Collection" take any title', async ({ testPage, context, extensionId }) => {
    const tab = { id: 1, url: `${base}/a?discount=50%25&x=%zz`, title: TITLE };

    const taskDialog = await openDialog(context, extensionId, 'task-modal', tab);
    await expect(taskDialog.locator('#summary')).toHaveValue(TITLE);
    await taskDialog.close();

    const { collection } = await send(testPage, { action: 'createCollection', params: { name: 'Shopping' } });
    const collectionDialog = await openDialog(context, extensionId, 'collection-selector', tab);
    await collectionDialog.getByText('Shopping').click();
    const readTabs = async () => (await send(testPage, { action: 'getCompleteCollection', id: collection.id })).collection.folders.flatMap(folder => folder.tabs);
    await expect.poll(async () => (await readTabs()).map(({ url, title }) => ({ url, title }))).toEqual([{ url: tab.url, title: TITLE }]);
  });
});

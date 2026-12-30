/**
 * The actions of the dashboard do what they say, with the mouse and with the keyboard, and
 * report a failure as a failure.
 */

import { Buffer } from 'buffer';
import { test, expect } from './fixtures/extension.js';
import { send, openDashboard, openExtensionPage, startWebsite } from './fixtures/pages.js';

let website;
let base;

test.beforeAll(async () => {
  website = await startWebsite();
  ({ base } = website);
});

test.beforeEach(async ({ testPage }) => {
  await send(testPage, { action: 'clearAllData' });
});

test.afterAll(() => website.stop());

const addTask = async (page, params) => (await send(page, { action: 'createTask', params: { summary: 'Task', ...params } })).task;
const readTask = async (page, id) => (await send(page, { action: 'getTask', id })).task;
const getTab = (page, id) => page.evaluate(tabId => chrome.tabs.get(tabId), id);

test.describe('Tasks', () => {
  test('the shortcuts change the task that has the focus', async ({ testPage, context, extensionId }) => {
    const first = await addTask(testPage, { summary: 'First', dueDate: '2030-01-01' });
    const second = await addTask(testPage, { summary: 'Second', dueDate: '2030-01-02' });
    const dashboard = await openDashboard(context, extensionId, 'tasks');
    await expect(dashboard.locator('.kanban-card')).toHaveCount(2);

    await dashboard.keyboard.press('ArrowDown');
    await dashboard.keyboard.press('ArrowDown');
    await expect(dashboard.locator('.kanban-card.keyboard-focused')).toHaveText(/Second/);
    await dashboard.keyboard.press('4');
    await expect.poll(async () => (await readTask(testPage, second.id)).priority).toBe('critical');

    // The task keeps the focus when the board is loaded again
    await expect(dashboard.locator('.kanban-card.keyboard-focused')).toHaveText(/Second/);
    dashboard.once('dialog', dialog => dialog.accept());
    await dashboard.keyboard.press('d');
    await expect(dashboard.locator('.kanban-card')).toHaveCount(1);
    expect(await readTask(testPage, second.id)).toBeFalsy();
    expect(await readTask(testPage, first.id)).toMatchObject({ priority: 'medium' });

    // Copying is not the shortcut "c"
    await dashboard.keyboard.press('Control+c');
    await expect(dashboard.locator('#taskDetailModal')).toBeHidden();
    await dashboard.keyboard.press('c');
    await expect(dashboard.locator('#taskDetailModal')).toBeVisible();

    // In the dialog, keys are text. Escape closes it
    await expect(dashboard.locator('#taskDetailSummary')).toBeFocused();
    await dashboard.keyboard.type('nod');
    await expect(dashboard.locator('#taskDetailSummary')).toHaveValue('nod');
    await dashboard.keyboard.press('Escape');
    await expect(dashboard.locator('#taskDetailModal')).toBeHidden();
    await dashboard.close();
  });

  test('sorting by priority has critical tasks at one end', async ({ testPage, context, extensionId }) => {
    for (const priority of ['medium', 'critical', 'low', 'high']) await addTask(testPage, { summary: priority, priority });
    const dashboard = await openDashboard(context, extensionId, 'tasks');
    await dashboard.click('#tasksViewList');

    await dashboard.click('th[data-sort="priority"]');
    await expect(dashboard.locator('.task-summary')).toHaveText(['critical', 'high', 'medium', 'low']);
    await dashboard.click('th[data-sort="priority"]');
    await expect(dashboard.locator('.task-summary')).toHaveText(['low', 'medium', 'high', 'critical']);
    await dashboard.close();
  });

  test('sorting by collection uses the names', async ({ testPage, context, extensionId }) => {
    for (const name of ['Beta', 'Alpha']) {
      const { collection } = await send(testPage, { action: 'createCollection', params: { name } });
      await addTask(testPage, { summary: `In ${name}`, collectionId: collection.id });
    }
    await addTask(testPage, { summary: 'In none' });
    const dashboard = await openDashboard(context, extensionId, 'tasks');
    await dashboard.click('#tasksViewList');
    await dashboard.click('th[data-sort="collection"]');
    await expect(dashboard.locator('.task-summary')).toHaveText(['In Alpha', 'In Beta', 'In none']);
    await dashboard.close();
  });

  test('the order that tasks are dragged into stays, also for tasks that a filter hides', async ({ testPage, context, extensionId }) => {
    for (const [index, name] of ['A', 'B', 'C', 'D'].entries()) {
      await addTask(testPage, { summary: name, dueDate: `2030-01-0${index + 1}`, priority: name === 'B' ? 'low' : 'high' });
    }
    const dashboard = await openDashboard(context, extensionId, 'tasks');
    await dashboard.click('#tasksViewList');
    await expect(dashboard.locator('.task-summary')).toHaveText(['A', 'B', 'C', 'D']);

    await dashboard.click('#toggleTasksFilters');
    await dashboard.check('.filter-checkbox[data-filter="priority"][value="high"]');
    await expect(dashboard.locator('.task-summary')).toHaveText(['A', 'C', 'D']);
    await dashboard.locator('.task-row').nth(2).dragTo(dashboard.locator('.task-row').nth(0), { targetPosition: { x: 200, y: 2 } });
    await expect(dashboard.locator('.task-summary')).toHaveText(['D', 'A', 'C']);
    await dashboard.waitForTimeout(300);

    await dashboard.uncheck('.filter-checkbox[data-filter="priority"][value="high"]');
    await expect(dashboard.locator('.task-summary')).toHaveText(['D', 'B', 'A', 'C']);
    await dashboard.close();
  });

  test('a filter without matches does not say that there are no tasks', async ({ testPage, context, extensionId }) => {
    await addTask(testPage, {});
    const dashboard = await openDashboard(context, extensionId, 'tasks');
    await dashboard.click('#tasksViewList');
    await dashboard.fill('#searchTasks', 'nothing like this');
    await expect(dashboard.locator('#tasksListContainer .empty-state')).toBeVisible();
    await expect(dashboard.locator('#createFirstTask')).toHaveCount(0);
    await dashboard.close();
  });

  test('linked pages are counted, and opening them says how many were opened', async ({ testPage, context, extensionId }) => {
    const snapshot = path => ({ tabId: null, url: base + path, title: path, chromeTabId: -1 });
    await addTask(testPage, { tabReferences: [snapshot('/one'), snapshot('/two')] });
    const dashboard = await openDashboard(context, extensionId, 'tasks');
    await expect(dashboard.locator('.kanban-card .tab-count')).toHaveText(/2/);

    await dashboard.click('.kanban-card [data-action="open-tabs"]', { force: true });
    await expect.poll(() => dashboard.evaluate(async prefix =>
      (await chrome.tabs.query({})).filter(tab => (tab.url || tab.pendingUrl).startsWith(prefix)).length, base)).toBe(2);
    await expect(dashboard.locator('.notification.success')).toHaveText(/2/);
    await dashboard.close();
  });
});

test.describe('Collections', () => {
  const addCollection = async (page, params) => (await send(page, { action: 'createCollection', params })).collection;

  test('searching keeps the text and the focus, and an empty page can import', async ({ context, extensionId }) => {
    const dashboard = await openDashboard(context, extensionId, 'collections');
    const collections = dashboard.locator('#collectionsContainer');
    const chooser = dashboard.waitForEvent('filechooser');
    await collections.getByRole('button', { name: 'Import' }).click();
    await (await chooser).setFiles({
      name: 'collections.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({
        version: '1.0',
        collections: ['Travel', 'Trains', 'Cooking'].map(name => ({ name, folders: [{ name: 'Pages', tabs: [{ url: `${base}/${name}`, title: name }] }] }))
      }))
    });
    await expect(collections.locator('.collection-card')).toHaveCount(3);

    await dashboard.click('#searchCollections');
    await dashboard.keyboard.type('tra', { delay: 150 });
    await expect(collections.locator('.collection-card')).toHaveCount(2);
    await dashboard.keyboard.type('v');
    await expect(collections.locator('.collection-card')).toHaveCount(1);
    await expect(dashboard.locator('#searchCollections')).toHaveValue('trav');

    await dashboard.keyboard.type('x');
    await expect(collections.locator('.empty-state')).toHaveText(/No Results Found/);
    await expect(dashboard.locator('#searchCollections')).toBeVisible();

    await dashboard.fill('#searchCollections', '');
    await dashboard.locator('.collection-card', { hasText: 'Travel' }).locator('[data-action="view-details"]').click();
    await expect(dashboard.locator('#collectionDetailsModal')).toContainText(`${new Date().getFullYear()}`); // Created
    await dashboard.close();
  });

  test('settings are shown as they are', async ({ testPage, context, extensionId }) => {
    const collection = await addCollection(testPage, { name: 'Immediate', settings: { trackingEnabled: true, syncDebounceMs: 0 } });
    await send(testPage, { action: 'updateCollection', id: collection.id, updates: { settings: { trackingEnabled: true, syncDebounceMs: 0 } } });
    const dashboard = await openDashboard(context, extensionId, 'collections');
    await dashboard.click('.collection-card [data-action="edit"]');
    await expect(dashboard.locator('#editSyncDebounceValue')).toHaveText('0.0s');
    await dashboard.close();
  });

  test('editing in the side panel keeps the icon, and a task leads to its collection', async ({ testPage, context, extensionId }) => {
    const collection = await addCollection(testPage, { name: 'Rockets', icon: '🚀' });
    await addTask(testPage, { summary: 'Launch', collectionId: collection.id });
    const panel = await openExtensionPage(context, extensionId, 'sidepanel/panel.html');

    await panel.click('#view-tasks-btn');
    await panel.locator('[data-action="view-collection"]').first().click();
    await expect(panel.locator('.collection-detail-view')).toContainText('Rockets');

    await panel.locator('.collection-detail-view [data-action="edit-collection"]').click();
    await panel.fill('#edit-name', 'Big rockets');
    await panel.locator('.modal').getByRole('button', { name: 'Save' }).click();
    await expect(panel.locator('.collection-detail-view')).toContainText('Big rockets');
    expect((await send(testPage, { action: 'getCollection', id: collection.id })).collection).toMatchObject({ name: 'Big rockets', icon: '🚀' });
    await panel.close();
  });

  test('the menu of the toolbar icon saves the window', async ({ testPage, serviceWorkerPage }) => {
    const windowId = await testPage.evaluate(async url => (await chrome.windows.create({ url })).id, `${base}/saved`);
    await expect.poll(() => testPage.evaluate(async id => (await chrome.tabs.query({ windowId: id }))[0].status, windowId)).toBe('complete');
    const notification = await serviceWorkerPage.evaluate(async id => {
      const [tab] = await chrome.tabs.query({ windowId: id });
      const shown = new Promise(resolve => {
        chrome.notifications.create = (id, options) => resolve(options);
      });
      chrome.contextMenus.onClicked.dispatch({ menuItemId: 'save-window-as-collection' }, tab);
      return shown;
    }, windowId);
    expect(notification).toMatchObject({ title: 'Window Saved' });

    const readCollections = async () => (await send(testPage, { action: 'getCollections' })).collections;
    expect(await readCollections()).toMatchObject([{ isActive: true, metadata: { tabCount: 1 } }]);

    // Later changes of the window are saved, too
    await testPage.evaluate(params => chrome.tabs.create(params), { windowId, url: `${base}/later` });
    await expect.poll(async () => (await readCollections())[0].metadata.tabCount, { timeout: 15000 }).toBe(2);
    await testPage.evaluate(id => chrome.windows.remove(id), windowId);
  });
});

test.describe('All Tabs', () => {
  const openTab = (page, path, options = {}) => page.evaluate(async ([url, options]) => {
    const tab = await chrome.tabs.create({ url, active: false, ...options });
    for (let i = 0; i < 100 && (await chrome.tabs.get(tab.id)).status !== 'complete'; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return tab.id;
  }, [`${base}${path}`, options]);
  const closeWebsite = page => page.evaluate(async url =>
    chrome.tabs.remove((await chrome.tabs.query({ url: `${url}/*` })).map(tab => tab.id)), base);
  const card = (page, path) => page.locator('.tab-card', { has: page.locator(`.tab-title[title="${path}"]`) });
  const row = (page, path) => page.locator('.tree-tab', { has: page.locator(`.tree-tab-title[title="${path}"]`) });
  const reload = page => page.evaluate(() => document.dispatchEvent(new Event('updateWindowFilter'))); // As after renaming windows
  const selectedCount = page => page.locator('#selectedCount');

  test.afterEach(async ({ testPage }) => closeWebsite(testPage));

  test('grid and tree leave the rest of the dashboard alone', async ({ testPage, context, extensionId }) => {
    await openTab(testPage, '/a');
    const dashboard = await openDashboard(context, extensionId, 'tabs');
    await dashboard.click('#tabs .view-toggle-btn[data-view="tree"]');
    await expect(row(dashboard, '/a')).toBeVisible();
    await expect(dashboard.locator('#tabsGrid')).toBeHidden();

    await dashboard.click('.nav-item[data-view="export-import"]');
    await expect(dashboard.locator('#export-import .view-content')).toBeVisible();
    await dashboard.click('.nav-item[data-view="tasks"]');
    await expect(dashboard.locator('#tasksViewKanban')).toHaveClass(/active/);

    // The choice is still there after a visit elsewhere
    await dashboard.click('.nav-item[data-view="tabs"]');
    await expect(row(dashboard, '/a')).toBeVisible();
    await dashboard.click('#tabs .view-toggle-btn[data-view="grid"]');
    await expect(card(dashboard, '/a')).toBeVisible();
    await expect(dashboard.locator('#tabsTree')).toBeHidden();
    await dashboard.close();
  });

  test('selects a range with Shift, and everything that is shown with Ctrl+A', async ({ testPage, context, extensionId }) => {
    for (const path of ['/a1', '/a2', '/a3', '/a4', '/other']) await openTab(testPage, path);
    const dashboard = await openDashboard(context, extensionId, 'tabs');
    await dashboard.fill('#searchTabs', base);
    await expect(dashboard.locator('.tab-card')).toHaveCount(5);

    await card(dashboard, '/a1').locator('.tab-select-wrapper').click({ position: { x: 3, y: 3 } });
    await card(dashboard, '/a3').locator('.tab-select-wrapper').click({ position: { x: 3, y: 3 }, modifiers: ['Shift'] });
    await expect(selectedCount(dashboard)).toHaveText('3 tabs selected');
    await card(dashboard, '/a4').locator('.tab-checkbox').click({ modifiers: ['Shift'] });
    await expect(selectedCount(dashboard)).toHaveText('4 tabs selected');
    await expect(card(dashboard, '/a2')).toHaveClass(/selected/);

    // In the search box, Ctrl+A selects the text
    await dashboard.click('#clearSelection');
    await dashboard.fill('#searchTabs', `${base}/a`);
    await expect(dashboard.locator('.tab-card')).toHaveCount(4);
    await dashboard.press('#searchTabs', 'Control+a');
    await expect(dashboard.locator('#bulkToolbar')).toBeHidden();
    await dashboard.locator('#tabs h1').click();
    await dashboard.keyboard.press('Control+a');
    await expect(selectedCount(dashboard)).toHaveText('4 tabs selected');

    // The tree shows the same selection, and its rows work the same way
    await dashboard.click('#tabs .view-toggle-btn[data-view="tree"]');
    await expect(dashboard.locator('.tree-tab.selected')).toHaveCount(4);
    await expect(dashboard.locator('.tree-window-header .tree-select-checkbox')).toBeChecked();
    await row(dashboard, '/a2').click();
    await expect(selectedCount(dashboard)).toHaveText('3 tabs selected');
    expect(await dashboard.locator('.tree-window-header .tree-select-checkbox').evaluate(box => box.indeterminate)).toBe(true);
    await dashboard.locator('.tree-window-header .tree-select-checkbox').click();
    await expect(selectedCount(dashboard)).toHaveText('4 tabs selected');
    await row(dashboard, '/a1').click();
    await row(dashboard, '/a4').click({ modifiers: ['Shift'] });
    await expect(dashboard.locator('#bulkToolbar')).toBeHidden();

    // Tabs that have been closed are not selected any more
    await row(dashboard, '/a1').click();
    await row(dashboard, '/a2').click();
    await testPage.evaluate(async url => chrome.tabs.remove((await chrome.tabs.query({ url }))[0].id), `${base}/a1`);
    await reload(dashboard);
    await expect(selectedCount(dashboard)).toHaveText('1 tab selected');
    await dashboard.click('#tabs .view-toggle-btn[data-view="grid"]');
    await dashboard.close();
  });

  test('works with the keyboard', async ({ testPage, context, extensionId }) => {
    const ids = [];
    for (const path of ['/k1', '/k2', '/k3']) ids.push(await openTab(testPage, path));
    await testPage.evaluate(tabIds => chrome.tabs.group({ tabIds }), ids.slice(0, 2));
    const dashboard = await openDashboard(context, extensionId, 'tabs');
    await dashboard.keyboard.press('/');
    await expect(dashboard.locator('#searchTabs')).toBeFocused();
    await dashboard.keyboard.type(`${base}/k`);
    await expect(dashboard.locator('.tab-card')).toHaveCount(3);
    await dashboard.locator('#tabs h1').click();

    await dashboard.keyboard.press('ArrowRight');
    await dashboard.keyboard.press('ArrowRight');
    await expect(card(dashboard, '/k2')).toBeFocused();
    await dashboard.keyboard.press('Space');
    await expect(card(dashboard, '/k2')).toHaveClass(/selected/);

    await dashboard.click('#tabs .view-toggle-btn[data-view="tree"]');
    await dashboard.locator('.tree-group-header').focus();
    await dashboard.keyboard.press('Enter');
    await expect(dashboard.locator('.tree-group-header')).toHaveAttribute('aria-expanded', 'false');
    await expect(row(dashboard, '/k1')).toBeHidden();

    // It stays collapsed when the view is loaded again, and the arrow keys skip what is not visible
    await reload(dashboard);
    await expect(dashboard.locator('.tree-group-header')).toHaveClass(/collapsed/);
    await dashboard.locator('.tree-group-header').focus();
    await dashboard.keyboard.press('ArrowDown');
    await expect(row(dashboard, '/k3')).toBeFocused();
    await dashboard.keyboard.press('Enter');
    await expect.poll(async () => (await getTab(testPage, ids[2])).active).toBe(true);

    // Escape clears the search first, then the selection
    await dashboard.bringToFront();
    await dashboard.keyboard.press('Escape');
    await expect(dashboard.locator('#searchTabs')).toHaveValue('');
    await expect(dashboard.locator('#bulkToolbar')).toBeVisible();
    await dashboard.keyboard.press('Escape');
    await expect(dashboard.locator('#bulkToolbar')).toBeHidden();
    await dashboard.click('#tabs .view-toggle-btn[data-view="grid"]');
    await dashboard.close();
  });

  test('groups only when a name is confirmed, and renames and closes groups once', async ({ testPage, context, extensionId }) => {
    const ids = [await openTab(testPage, '/g1'), await openTab(testPage, '/g2')];
    const dashboard = await openDashboard(context, extensionId, 'tabs');
    await dashboard.fill('#searchTabs', `${base}/g`);
    await card(dashboard, '/g1').locator('.tab-checkbox').click();
    await card(dashboard, '/g2').locator('.tab-checkbox').click();

    dashboard.once('dialog', dialog => dialog.dismiss());
    await dashboard.click('.bulk-action-btn[data-action="group"]');
    await expect(selectedCount(dashboard)).toHaveText('2 tabs selected');
    expect((await getTab(testPage, ids[0])).groupId).toBe(-1);

    dashboard.once('dialog', dialog => dialog.accept('Mine'));
    await dashboard.click('.bulk-action-btn[data-action="group"]');
    await expect(dashboard.locator('.notification.success')).toHaveText('Created group "Mine" with 2 tabs');
    const { groupId } = await getTab(testPage, ids[0]);
    const getTitle = () => testPage.evaluate(async id => (await chrome.tabGroups.get(id)).title, groupId);
    expect(await getTitle()).toBe('Mine');

    await dashboard.click('#tabs .view-toggle-btn[data-view="tree"]');
    const header = dashboard.locator('.tree-group-header');
    const rename = async (...keys) => {
      await header.hover();
      await header.locator('[data-action="rename-group"]').click();
      await dashboard.keyboard.type('New name');
      for (const key of keys) await dashboard.keyboard.press(key);
    };
    await rename('Escape');
    await expect(header.locator('.tree-group-name')).toHaveText('Mine');
    await expect(dashboard.locator('#searchTabs')).toHaveValue(`${base}/g`);
    await rename('Enter');
    await expect.poll(getTitle).toBe('New name');
    await expect(header.locator('.tree-group-name')).toHaveText('New name');

    // The view has been loaded several times by now, but the question comes once
    let questions = 0;
    dashboard.on('dialog', dialog => {
      questions++;
      dialog.accept();
    });
    await header.hover();
    await header.locator('[data-action="close-group"]').click();
    await expect(dashboard.locator('.tree-tab')).toHaveCount(0);
    expect(questions).toBe(1);
    await dashboard.click('#tabs .view-toggle-btn[data-view="grid"]');
    await dashboard.close();
  });

  test('keeps what is typed into the search while the tabs load', async ({ testPage, context, extensionId }) => {
    for (const path of ['/found', '/other']) await openTab(testPage, path);
    const dashboard = await openDashboard(context, extensionId, 'overview');
    await dashboard.evaluate(() => {
      document.querySelector('.nav-item[data-view="tabs"]').click();
      const search = document.getElementById('searchTabs');
      search.value = '/found'; // Loading has started, and needs answers of the background to go on
      search.dispatchEvent(new Event('input'));
    });
    await expect(card(dashboard, '/found')).toBeVisible();
    await expect(dashboard.locator('.tab-card')).toHaveCount(1);
    await expect(dashboard.locator('#searchTabs')).toHaveValue('/found');

    // The same while the page is loaded again, but not when the user comes from another view
    await reload(dashboard);
    await expect(dashboard.locator('.tab-card')).toHaveCount(1);
    await dashboard.click('.nav-item[data-view="overview"]');
    await dashboard.click('.nav-item[data-view="tabs"]');
    await expect(card(dashboard, '/other')).toBeVisible();
    await expect(dashboard.locator('#searchTabs')).toHaveValue('');
    await dashboard.close();
  });

  test('moves a group to one new window, and asks before it closes many tabs', async ({ testPage, context, extensionId }) => {
    const ids = [];
    for (let i = 1; i <= 11; i++) ids.push(await openTab(testPage, `/m${i}`));
    await testPage.evaluate(async tabIds => {
      await chrome.tabGroups.update(await chrome.tabs.group({ tabIds }), { title: 'Together' });
    }, ids.slice(0, 3));
    const windowsBefore = await testPage.evaluate(async () => (await chrome.windows.getAll()).length);
    const dashboard = await openDashboard(context, extensionId, 'tabs');
    await dashboard.fill('#searchTabs', `${base}/m`);
    await dashboard.locator('#tabs h1').click();

    for (const path of ['/m1', '/m2', '/m3']) await card(dashboard, path).locator('.tab-checkbox').click();
    await dashboard.click('.bulk-action-btn[data-action="move"]');
    await expect(dashboard.locator('#moveWindowDialog')).toHaveAttribute('role', 'dialog');
    await dashboard.click('#moveWindowDialog [data-window-id="new"]');
    await expect(dashboard.locator('.notification.success')).toHaveText('Moved 3 tabs to new window');
    const moved = await Promise.all(ids.slice(0, 3).map(id => getTab(testPage, id)));
    expect(new Set(moved.map(tab => tab.windowId)).size).toBe(1);
    expect(new Set(moved.map(tab => tab.groupId)).size).toBe(1);
    expect(await testPage.evaluate(async id => (await chrome.tabGroups.get(id)).title, moved[0].groupId)).toBe('Together');
    expect(await testPage.evaluate(async () => (await chrome.windows.getAll()).length)).toBe(windowsBefore + 1);

    await dashboard.bringToFront();
    await dashboard.keyboard.press('Control+a');
    await expect(selectedCount(dashboard)).toHaveText('11 tabs selected');
    await dashboard.click('.bulk-action-btn[data-action="close"]');
    await expect(dashboard.locator('#confirmModal')).toHaveCount(1);
    await expect(dashboard.locator('#confirmTitle')).toHaveText('Close 11 tabs?');
    await dashboard.keyboard.press('Escape');
    await expect(dashboard.locator('#confirmModal')).toBeHidden();
    await expect(selectedCount(dashboard)).toHaveText('11 tabs selected');
    await dashboard.click('.bulk-action-btn[data-action="close"]');
    await dashboard.click('#confirmProceed');
    await expect(dashboard.locator('.tab-card')).toHaveCount(0);
    await expect(dashboard.locator('.notification.success').last()).toHaveText('Closed 11 tabs');
    await dashboard.close();
  });

  test('the Duplicates filter compares addresses like the rest of the extension', async ({ testPage, context, extensionId }) => {
    for (const path of ['/page?utm_source=x', '/page']) await openTab(testPage, path);
    const videos = base.replace('127.0.0.1', 'youtube.com.localhost');
    for (const id of [1, 2]) await openTab(testPage, '', { url: `${videos}/watch?v=${id}` });
    const dashboard = await openDashboard(context, extensionId, 'tabs');
    await dashboard.fill('#searchTabs', base.split(':').at(-1)); // The port
    await expect(dashboard.locator('.tab-card')).toHaveCount(4);
    await dashboard.selectOption('#filterTabs', 'duplicates');
    await expect(dashboard.locator('.tab-card')).toHaveCount(2);
    await expect(card(dashboard, '/page')).toBeVisible();
    await dashboard.close();
    await testPage.evaluate(async url => chrome.tabs.remove((await chrome.tabs.query({ url: `${url}/*` })).map(tab => tab.id)), videos);
  });

  test('Quick Organize counts what there is and does what is ticked', async ({ testPage, context, extensionId }) => {
    for (const path of ['/q1', '/q2', '/q3', '/q3']) await openTab(testPage, path);
    const dashboard = await openDashboard(context, extensionId, 'overview');
    await dashboard.click('#quickOrganize');
    await expect(dashboard.locator('#dupeCount')).toHaveText('(1 found)');
    await expect(dashboard.locator('#domainGroupCount')).toHaveText('(1 group)');
    await expect(dashboard.locator('#inactiveCount')).toHaveText('(0 tabs)');
    await expect(dashboard.locator('#unusedCount')).toHaveText(/\([4-9] tabs\)/);
    await expect(dashboard.locator('#orgSnoozeInactive')).not.toBeChecked();

    await dashboard.click('#executeOrganize');
    await expect(dashboard.locator('.notification.success')).toHaveText('Done: closed duplicate 1 tab, grouped 3 tabs');
    const tabs = await testPage.evaluate(async url => chrome.tabs.query({ url: `${url}/*` }), base);
    expect(tabs).toHaveLength(3);
    expect(new Set(tabs.map(tab => tab.groupId)).size).toBe(1);

    await dashboard.click('#quickOrganize');
    await expect(dashboard.locator('#dupeCount')).toHaveText('(0 found)');
    await expect(dashboard.locator('#domainGroupCount')).toHaveText('(0 groups)');
    await dashboard.click('#executeOrganize');
    await expect(dashboard.locator('.notification.info')).toHaveText('There was nothing to organize');
    await dashboard.close();
  });
});

test.describe('Other pages', () => {
  test('the overview shows real numbers', async ({ testPage, context, extensionId }) => {
    const [tabId] = await testPage.evaluate(async url => {
      const tabs = await Promise.all([1, 2].map(n => chrome.tabs.create({ url: `${url}/o${n}`, active: false })));
      const groupId = await chrome.tabs.group({ tabIds: tabs[1].id });
      await chrome.tabGroups.update(groupId, { collapsed: true });
      return tabs.map(tab => tab.id);
    }, base);
    await expect.poll(async () => (await getTab(testPage, tabId)).status).toBe('complete');
    await send(testPage, { action: 'snoozeTabs', tabIds: [tabId], minutes: 120 });

    const dashboard = await openDashboard(context, extensionId, 'overview');
    await expect(dashboard.locator('#statGroupsInfo')).toHaveText('1 collapsed');
    await expect(dashboard.locator('#statNextWake')).toHaveText('Next in 2 hours');
    await expect(dashboard.locator('#statTabsChange')).toHaveText(/^[1-9]\d* opened today$/);
    await dashboard.close();
  });

  test('the history shows the chosen day', async ({ testPage, context, extensionId }) => {
    await send(testPage, { action: 'createCollection', params: { name: 'Something' } });
    const [tabId] = await testPage.evaluate(async url => [(await chrome.tabs.create({ url, active: false })).id], base);
    await send(testPage, { action: 'closeTabs', tabIds: [tabId] });

    const dashboard = await openDashboard(context, extensionId, 'history');
    const items = dashboard.locator('.history-item');
    await expect(items.first()).toBeVisible();
    await dashboard.fill('#historyDate', '2020-02-03');
    await expect(items).toHaveCount(0);
    await expect(dashboard.locator('#historyContainer .empty-state')).toBeVisible();
    const today = await dashboard.evaluate(() => {
      const now = new Date();
      return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, '0')).join('-');
    });
    await dashboard.fill('#historyDate', today);
    await expect(items.first()).toBeVisible();
    await dashboard.close();
  });

  test('groups open and close with the keyboard', async ({ testPage, context, extensionId }) => {
    await testPage.evaluate(async url => {
      const tab = await chrome.tabs.create({ url: `${url}/grouped`, active: false });
      await chrome.tabGroups.update(await chrome.tabs.group({ tabIds: tab.id }), { title: 'Keyboard' });
    }, base);
    const dashboard = await openDashboard(context, extensionId, 'groups');
    const group = dashboard.locator('.group-card', { hasText: 'Keyboard' });
    const toggle = group.getByRole('button', { name: 'Show or hide the tabs of this group' });
    await toggle.focus();
    await dashboard.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(group.locator('.group-tabs')).toHaveClass(/collapsed/);
    await group.locator('h3').click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await group.getByRole('button', { name: 'Close group' }).click();
    await expect(group).toHaveCount(0);
    await dashboard.close();
  });

  test('the shortcut help lists the shortcuts of all pages', async ({ context, extensionId }) => {
    const dashboard = await openDashboard(context, extensionId, 'tabs');
    await dashboard.keyboard.press('Shift+?');
    const help = dashboard.locator('.shortcuts-container');
    await expect(help).toContainText('All Tabs');
    await expect(help).not.toContainText(/dashboard_|undefined/);
    await dashboard.keyboard.press('Escape');
    await expect(help).toBeHidden();
    await dashboard.close();
  });

  test('a backup brings back collections with their tasks, comments and linked tabs', async ({ testPage, context, extensionId }) => {
    const { collection } = await send(testPage, { action: 'createCollection', params: { name: 'Trip', icon: '🚂', color: '#123456' } });
    const { folder } = await send(testPage, { action: 'createFolder', params: { collectionId: collection.id, name: 'Trains', color: 'blue', position: 0 } });
    const { tab } = await send(testPage, { action: 'createTab', params: { collectionId: collection.id, folderId: folder.id, url: `${base}/train`, title: 'Train', position: 0 } });
    const task = await addTask(testPage, { summary: 'Book', collectionId: collection.id, tabIds: [tab.id], dueDate: '2030-05-17' });
    await send(testPage, { action: 'addTaskComment', taskId: task.id, text: 'Window seat' });
    await addTask(testPage, { summary: 'Without a collection', priority: 'critical' });
    const backup = await send(testPage, { action: 'exportData', options: { scope: 'all-windows', format: 'json' } });
    backup.session = { ...backup.session, tabs: [], windows: [], groups: [] };
    await send(testPage, { action: 'clearAllData' });

    const dashboard = await openDashboard(context, extensionId, 'export-import');
    await dashboard.setInputFiles('#importFile', {
      name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup))
    });
    await expect(dashboard.locator('#importSummaryList')).toContainText('2 tasks');
    await dashboard.click('#confirmImport');
    await expect(dashboard.locator('.notification.success')).toBeVisible();

    const { tasks } = await send(testPage, { action: 'getTasks', filters: {} });
    expect(tasks.map(({ summary }) => summary).sort()).toEqual(['Book', 'Without a collection']);
    const restored = tasks.find(({ summary }) => summary === 'Book');
    expect(restored).toMatchObject({ createdAt: task.createdAt, dueDate: task.dueDate, comments: [{ text: 'Window seat' }] });
    const complete = await send(testPage, { action: 'getCompleteCollection', id: restored.collectionId });
    expect(JSON.stringify(complete)).toContain(restored.tabIds[0]);
    await dashboard.close();
  });
});

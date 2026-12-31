/**
 * A page of the extension does not know what was changed on another page since it was loaded.
 * Saving a form must not undo that: it shows what is stored when it is opened, and it saves only
 * what the user has changed in it.
 */

import { test, expect } from './fixtures/extension.js';
import { openDashboard, openExtensionPage, send, startWebsite } from './fixtures/pages.js';

let website;

test.beforeAll(async () => { website = await startWebsite(); });
test.afterAll(() => website.stop());

test.beforeEach(async ({ testPage }) => {
  await send(testPage, { action: 'clearAllData' });
});

const readCollection = async (page, id) => (await send(page, { action: 'getCompleteCollection', id })).collection;
const readTask = async (page, id) => (await send(page, { action: 'getTask', id })).task;

async function openPanel(context, extensionId) {
  return openExtensionPage(context, extensionId, 'sidepanel/panel.html');
}

/** Opens a form, and waits until it has the focus: it gets it a frame later, and keys pressed before go elsewhere */
async function openForm(page, form) {
  await form.edit(page);
  await page.waitForFunction(selector => document.querySelector(selector)?.closest('[role="dialog"]')?.contains(document.activeElement), form.name ?? form.summary);
}

/** Where a collection can be edited, and how */
const collectionForms = {
  'the list of the side panel': {
    open: openPanel,
    edit: page => page.click('.action-edit'),
    name: '#edit-name', description: '#edit-description', tags: '#edit-tags',
    save: page => page.click('.modal button:has-text("Save")')
  },
  'the details in the side panel': {
    open: async (context, extensionId) => {
      const page = await openPanel(context, extensionId);
      await page.click('.action-view-details');
      return page;
    },
    edit: page => page.click('[data-action="edit-collection"]'),
    name: '#edit-name', description: '#edit-description', tags: '#edit-tags',
    save: page => page.click('.modal button:has-text("Save")')
  },
  'the dashboard': {
    open: (context, extensionId) => openDashboard(context, extensionId, 'collections'),
    edit: page => page.click('.collection-card [data-action="edit"], [data-action="edit"][data-collection-id]'),
    name: '#editCollectionName', description: '#editCollectionDescription', tags: '#editCollectionTags',
    save: page => page.click('#saveEditCollection')
  }
};

for (const [place, form] of Object.entries(collectionForms)) {
  test(`editing a collection in ${place} keeps what was changed elsewhere`, async ({ testPage, context, extensionId }) => {
    const { collection: { id } } = await send(testPage, {
      action: 'createCollection', params: { name: 'Trip', description: 'old text', tags: ['old'] }
    });
    const change = updates => send(testPage, { action: 'updateCollection', id, updates });
    const page = await form.open(context, extensionId);
    await page.getByText('Trip').filter({ visible: true }).first().waitFor(); // The list is hidden behind the details

    // Before the form is opened: it shows the new text
    await change({ description: 'new text' });
    await openForm(page, form);
    await expect(page.locator(form.description)).toHaveValue('new text');

    // While it is open: only what the user changes is saved
    await change({ tags: ['new'], settings: { trackingEnabled: false, syncDebounceMs: 7000 } });
    await page.fill(form.name, 'Journey');
    await form.save(page);

    await expect.poll(async () => (await readCollection(testPage, id)).name).toBe('Journey');
    expect(await readCollection(testPage, id)).toMatchObject({
      description: 'new text', tags: ['new'], settings: { trackingEnabled: false, syncDebounceMs: 7000 }
    });

    await expect(page.locator(form.name)).toBeHidden();

    // Emptying a field is a change as well
    await openForm(page, form);
    await expect(page.locator(form.name)).toHaveValue('Journey');
    await page.fill(form.description, '');
    await page.fill(form.tags, '');
    await form.save(page);
    await expect.poll(async () => (await readCollection(testPage, id)).tags).toEqual([]);
    const { name, description } = await readCollection(testPage, id);
    expect([name, description || '']).toEqual(['Journey', '']);
    await page.close();
  });
}

/** Where a task can be edited, and how */
const taskForms = {
  'the tasks of the side panel': {
    open: async (context, extensionId) => {
      const page = await openPanel(context, extensionId);
      await page.click('#view-tasks-btn');
      return page;
    },
    edit: page => page.click('.task-action[data-action="edit"]'),
    summary: '#task-summary', notes: '#task-notes',
    save: page => page.click('.modal button:has-text("Save")')
  },
  'the details of a collection': {
    open: async (context, extensionId) => {
      const page = await openPanel(context, extensionId);
      await page.click('.action-view-details');
      return page;
    },
    edit: page => page.click('[data-action="edit-task"]'),
    summary: '#task-summary', notes: '#task-notes',
    save: page => page.click('.modal button:has-text("Save")')
  },
  'the board of the dashboard': {
    open: (context, extensionId) => openDashboard(context, extensionId, 'tasks'),
    edit: page => page.click('.kanban-card-title'),
    summary: '#taskDetailSummary', notes: '#taskDetailNotes',
    save: page => page.click('#saveTaskDetailBtn')
  },
  'the list of the dashboard': {
    open: async (context, extensionId) => {
      const page = await openDashboard(context, extensionId, 'tasks');
      await page.click('#tasksViewList');
      return page;
    },
    edit: page => page.click('.task-row [data-action="edit"]'),
    summary: '#taskDetailSummary', notes: '#taskDetailNotes',
    save: page => page.click('#saveTaskDetailBtn')
  }
};

for (const [place, form] of Object.entries(taskForms)) {
  test(`editing a task in ${place} keeps what was changed elsewhere`, async ({ testPage, context, extensionId }) => {
    const { collection } = await send(testPage, { action: 'createCollection', params: { name: 'Trip' } });
    const { task: { id } } = await send(testPage, {
      action: 'createTask', params: { summary: 'Book', notes: 'old text', status: 'open', collectionId: collection.id }
    });
    const change = updates => send(testPage, { action: 'updateTask', id, updates });
    const page = await form.open(context, extensionId);
    await page.locator('text=Book >> visible=true').first().waitFor();

    await change({ notes: 'new text' });
    await openForm(page, form);
    await expect(page.locator(form.notes)).toHaveValue('new text');

    // To a collection that the page does not know yet
    const { collection: newer } = await send(testPage, { action: 'createCollection', params: { name: 'Newer' } });
    const changes = {
      status: 'active', priority: 'high', dueDate: Date.UTC(2030, 4, 17), tags: ['new'], collectionId: newer.id,
      tabReferences: [{ url: `${website.base}/linked`, title: 'Linked' }]
    };
    await change(changes);
    await page.fill(form.summary, 'Book hotel');
    await form.save(page);

    await expect.poll(async () => (await readTask(testPage, id)).summary).toBe('Book hotel');
    expect(await readTask(testPage, id)).toMatchObject({ notes: 'new text', ...changes });
    await page.close();
  });
}

test('a task stays in a collection that the page does not know', async ({ testPage, context, extensionId }) => {
  const { task: { id } } = await send(testPage, { action: 'createTask', params: { summary: 'Book' } });
  const page = await taskForms['the tasks of the side panel'].open(context, extensionId);
  await page.locator('text=Book >> visible=true').first().waitFor();
  const { collection } = await send(testPage, { action: 'createCollection', params: { name: 'Newer' } });
  await send(testPage, { action: 'updateTask', id, updates: { collectionId: collection.id } });

  await openForm(page, taskForms['the tasks of the side panel']);
  await page.fill('#task-summary', 'Book hotel');
  await page.click('.modal button:has-text("Save")');

  await expect.poll(async () => (await readTask(testPage, id)).summary).toBe('Book hotel');
  expect((await readTask(testPage, id)).collectionId).toBe(collection.id);
  await page.close();
});

test('leaving the note of a tab saves it only if it was changed', async ({ testPage, context, extensionId }) => {
  const windowId = await testPage.evaluate(async url => (await chrome.windows.create({ url, focused: false })).id, `${website.base}/page`);
  const { collection } = await send(testPage, { action: 'captureWindow', windowId, metadata: { name: 'Trip' } });
  const readTab = async () => (await readCollection(testPage, collection.id)).tabs[0];
  const { id } = await readTab();
  const change = note => send(testPage, { action: 'updateTab', id, updates: { note } });
  await change('old text');
  const page = await collectionForms['the details in the side panel'].open(context, extensionId);
  const input = page.locator('.tab-note-input');
  await expect(input).toHaveValue('old text');
  await page.evaluate(() => document.querySelectorAll('.folder-tabs').forEach(tabs => tabs.classList.replace('collapsed', 'expanded')));

  await change('new text');
  await input.focus();
  await input.blur();
  await page.waitForTimeout(500); // Nothing must happen
  expect((await readTab()).note).toBe('new text');

  await input.fill('my text');
  await input.blur();
  await expect.poll(async () => (await readTab()).note).toBe('my text');

  await input.fill('');
  await input.blur();
  await expect.poll(async () => (await readTab()).note || '').toBe('');

  await testPage.evaluate(id => chrome.windows.remove(id), windowId);
  await page.close();
});

test('saving the settings of a collection leaves the others as they are', async ({ testPage, context, extensionId }) => {
  const windowId = await testPage.evaluate(async url => (await chrome.windows.create({ url, focused: false })).id, `${website.base}/page`);
  const { collection: { id } } = await send(testPage, { action: 'captureWindow', windowId, metadata: { name: 'Trip' } });
  const page = await collectionForms['the details in the side panel'].open(context, extensionId);
  await page.locator('[data-setting="syncDebounceMs"]').waitFor({ state: 'attached' }); // Folded in

  await send(testPage, { action: 'updateCollectionSettings', collectionId: id, settings: { trackingEnabled: false } });
  await page.evaluate(() => {
    document.querySelector('[data-setting="syncDebounceMs"]').value = '5000';
    document.querySelector('[data-action="save-settings"]').click();
  });

  await expect.poll(async () => (await readCollection(testPage, id)).settings.syncDebounceMs).toBe(5000);
  expect((await readCollection(testPage, id)).settings.trackingEnabled).toBe(false);
  await testPage.evaluate(id => chrome.windows.remove(id), windowId);
  await page.close();
});

test('saving a rule does not switch it on again', async ({ testPage, context, extensionId }) => {
  await send(testPage, {
    action: 'updateRules',
    rules: [{ id: 'r1', name: 'Pin', enabled: true, when: { all: [{ subject: 'url', operator: 'contains', value: 'x.test' }] }, then: [{ type: 'pin' }], trigger: { type: 'manual' } }]
  });
  const page = await openDashboard(context, extensionId, 'rules');
  await page.click('.rule-card [data-action="edit"]');

  await send(testPage, { action: 'toggleRule', ruleId: 'r1' }); // In the popup
  await page.fill('#ruleName', 'Pin pages');
  await page.click('#saveRuleBtn');
  await expect(page.locator('#ruleModal')).toBeHidden();

  expect(await send(testPage, { action: 'getRules' })).toEqual([expect.objectContaining({ name: 'Pin pages', enabled: false })]);
  await page.close();
});

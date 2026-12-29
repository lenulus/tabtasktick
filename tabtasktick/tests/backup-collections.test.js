/**
 * A backup must bring back everything about collections and tasks, and a file that someone else
 * has written must not damage what is stored. These tests use the real services and a database.
 */

import 'fake-indexeddb/auto';
import { IDBObjectStore } from 'fake-indexeddb';
import { jest } from '@jest/globals';
import { createFakeBrowser, urls } from './utils/fake-browser.js';
import { closeDB } from '../services/utils/db.js';
import { exportData, importData } from '../services/ExportImportService.js';
import { importCollections } from '../services/execution/CollectionImportService.js';
import { buildCollection } from '../services/execution/CollectionService.js';
import { buildFolder } from '../services/execution/FolderService.js';
import { buildTab } from '../services/execution/TabService.js';
import { addComment, createTask, updateTask } from '../services/execution/TaskService.js';
import { selectTasks } from '../services/selection/selectTasks.js';
import {
  getAllCollections,
  getAllTabs,
  getAllTasks,
  getCompleteCollection,
  saveCompleteCollection
} from '../services/utils/storage-queries.js';

const originalChrome = global.chrome;
const STATE = { rules: [], settings: {}, statistics: {} };
const LINKED_PAGE = { tabId: null, chromeTabId: 77, title: 'Linked', url: 'https://linked.test/', favIconUrl: '', associatedAt: 5000 };

let browser;

const removeDatabase = () => {
  closeDB();
  return new Promise(resolve => { indexedDB.deleteDatabase('TabTaskTickDB').onsuccess = resolve; });
};
const backUp = async () => JSON.parse(JSON.stringify(await exportData({}, STATE, new Map())));
const restore = data => importData(data, { shouldImportRules: false }, STATE);

/** A collection with a grouped and an ungrouped tab */
async function saveCollection() {
  const collection = buildCollection({ name: 'Work', tags: ['a'], metadata: { createdAt: 1000, lastAccessed: 2000 } });
  const folder = buildFolder({ collectionId: collection.id, name: 'Docs', color: 'blue', position: 0 });
  const grouped = buildTab({ collectionId: collection.id, folderId: folder.id, url: 'https://a.test/', title: 'A', note: 'Read', position: 0 });
  const ungrouped = buildTab({ collectionId: collection.id, folderId: null, url: 'https://b.test/', title: 'B', position: 1 });
  await saveCompleteCollection({ collection, folders: [folder], tabs: [grouped, ungrouped] });
  return { collection, grouped, ungrouped };
}

const file = (...collections) => ({ version: '1.1', collections });

beforeEach(async () => {
  await removeDatabase();
  ['log', 'warn', 'error'].forEach(level => jest.spyOn(console, level).mockImplementation(() => {}));
  browser = createFakeBrowser();
  global.chrome = browser.chrome;
  browser.openWindow(urls('open', 1));
});

afterEach(async () => {
  await removeDatabase();
  global.chrome = originalChrome;
  jest.restoreAllMocks();
});

describe('a backup', () => {
  test('brings back comments, linked tabs and pages, dates and order of a task', async () => {
    const { collection, grouped, ungrouped } = await saveCollection();
    const task = await createTask({
      summary: 'Report', notes: 'Long', status: 'open', priority: 'critical', dueDate: '2030-05-17', tags: ['x'],
      collectionId: collection.id, tabIds: [grouped.id, ungrouped.id], tabReferences: [LINKED_PAGE], createdAt: 3000, position: 4
    });
    await addComment(task.id, 'First');
    const { completedAt } = await updateTask(task.id, { status: 'fixed' });
    const comments = (await getAllTasks())[0].comments;
    const backup = await backUp();
    await removeDatabase();

    const result = await restore(backup);

    expect(result).toMatchObject({ success: true, errors: [], imported: { collections: 1, tasks: 1 } });
    const [restored] = await getAllCollections();
    expect(restored).toMatchObject({ name: 'Work', tags: ['a'], isActive: false, metadata: { createdAt: 1000, lastAccessed: 2000 } });
    const { tabs, tasks } = await getCompleteCollection(restored.id);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      summary: 'Report', notes: 'Long', status: 'fixed', priority: 'critical', dueDate: Date.UTC(2030, 4, 17), tags: ['x'],
      createdAt: 3000, completedAt, position: 4, comments
    });
    expect(tasks[0].tabIds.map(id => tabs.find(tab => tab.id === id).url)).toEqual(['https://a.test/', 'https://b.test/']);
    // The number of the open tab stands for another page by now
    expect(tasks[0].tabReferences).toEqual([{ ...LINKED_PAGE, chromeTabId: -1 }]);
  });

  test('brings back tasks without a collection, with the pages of their tabs', async () => {
    const { ungrouped } = await saveCollection();
    await createTask({ summary: 'With page', collectionId: null, tabReferences: [LINKED_PAGE], createdAt: 1 });
    await createTask({ summary: 'With tab', collectionId: null, tabIds: [ungrouped.id], createdAt: 2 });
    await createTask({ summary: 'Of a deleted collection', collectionId: 'gone', createdAt: 3 });
    const backup = await backUp();
    await removeDatabase();

    await restore(backup);

    const tasks = await selectTasks({ collectionId: null, sortBy: 'createdAt' });
    expect(tasks.map(task => [task.summary, task.createdAt, task.tabReferences.map(page => page.url)])).toEqual([
      ['With page', 1, ['https://linked.test/']],
      ['With tab', 2, ['https://b.test/']],
      ['Of a deleted collection', 3, []]
    ]);
  });

  test('does not add tasks that are still there', async () => {
    const task = await createTask({ summary: 'Once', collectionId: null });
    const backup = await backUp();
    await updateTask(task.id, { status: 'fixed' });

    await restore(backup);

    expect((await getAllTasks()).map(({ summary, status }) => [summary, status])).toEqual([['Once', 'fixed']]);
  });

  test('fails if the collections cannot be read, instead of leaving them out', async () => {
    const open = jest.spyOn(indexedDB, 'open').mockImplementation(() => { throw new Error('Disk error'); });
    closeDB();

    await expect(backUp()).rejects.toThrow('Disk error');
    open.mockRestore();
  });
});

describe('an imported file', () => {
  test('with unusable values is imported completely, with defaults in their place', async () => {
    const result = await importCollections(file({
      name: 'Odd',
      tags: 'work, reading, work',
      description: { not: 'text' },
      settings: { trackingEnabled: false, syncDebounceMs: 'soon' },
      folders: [
        { name: 'Colorful', color: 'turquoise', tabs: [{ url: 'https://a.test/', note: 'n'.repeat(300) }, null, 'x'] },
        null
      ],
      ungroupedTabs: 'none',
      tasks: [
        { summary: 'Task', status: 'done', priority: 'urgent', tags: 'one', comments: ['?', { text: 'Kept' }], tabReferences: [null] },
        { summary: 5 }
      ]
    }));

    expect(result.errors).toEqual([]);
    const [collection] = await getAllCollections();
    expect(collection).toMatchObject({
      tags: ['work', 'reading'], description: undefined,
      settings: { trackingEnabled: false, syncDebounceMs: 2000 }, metadata: { tabCount: 1, folderCount: 1 }
    });
    const { folders, tabs, tasks } = await getCompleteCollection(collection.id);
    expect(folders[0]).toMatchObject({ name: 'Colorful', color: 'grey' });
    expect(tabs[0]).toMatchObject({ url: 'https://a.test/', title: 'https://a.test/', note: 'n'.repeat(255) });
    expect(tasks[0]).toMatchObject({ status: 'open', priority: 'medium', tags: ['one'], comments: [{ text: 'Kept' }] });
    expect(result.stats.warnings.length).toBeGreaterThan(5);
  });

  test('cannot bring in pages that must not be opened', async () => {
    // eslint-disable-next-line no-script-url -- such an address must be refused
    const addresses = ['data:text/html,x', 'javascript:alert(1)', 'file://server/share/x.html', 'not an address'];
    const allowed = ['https://a.test/', 'file:///home/me/x.html', 'chrome://settings/'];

    await importCollections(file({
      name: 'Links',
      ungroupedTabs: [...addresses, ...allowed].map(url => ({ url, title: 'T' })),
      tasks: [{ summary: 'Task', tabSnapshots: [...addresses, ...allowed].map(url => ({ url })) }]
    }));

    expect((await getAllTabs()).map(tab => tab.url).sort()).toEqual([...allowed].sort());
    expect((await getAllTasks())[0].tabReferences.map(page => page.url)).toEqual(allowed);
  });

  test('leaves nothing behind of a collection that cannot be stored', async () => {
    jest.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (record) {
      if (record.url === 'https://b.test/') throw new Error('Disk full');
      return this.add(record);
    });

    const result = await importCollections(file(
      { name: 'Broken', folders: [{ name: 'F', color: 'red', tabs: [{ url: 'https://a.test/' }, { url: 'https://b.test/' }] }] },
      { name: 'Fine' }
    ));

    expect(result.errors).toEqual([{ collectionName: 'Broken', error: expect.stringContaining('Disk full') }]);
    expect((await getAllCollections()).map(collection => collection.name)).toEqual(['Fine']);
    expect(await getAllTabs()).toEqual([]);
  });

  test('replaces the existing collections only if all of it could be imported', async () => {
    await saveCollection();

    await importCollections(file({ name: 'New' }, { name: '' }), { mode: 'replace' });
    expect((await getAllCollections()).map(collection => collection.name).sort()).toEqual(['New', 'Work']);

    await expect(importCollections({ version: '9', collections: [{ name: 'New' }] }, { mode: 'replace' })).rejects.toThrow('Unsupported');
    expect(await getAllCollections()).toHaveLength(2);

    await importCollections(file({ name: 'Work' }), { mode: 'replace' });
    expect((await getAllCollections()).map(collection => collection.name)).toEqual(['Work']);
    expect(await getAllTabs()).toEqual([]);
  });
});

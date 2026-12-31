/**
 * Saved collections: saving a window, following it while it is used, opening and closing it.
 *
 * Runs the real services on an in-memory browser and database, so the tests check what the user
 * would find in a collection afterwards.
 */

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { jest } from '@jest/globals';
import { createFakeBrowser } from './utils/fake-browser.js';
import { compareWithWindow } from '../services/utils/collectionWindow.js';

const DELAY = 20; // Instead of 2000 ms, how soon changes are saved
const url = name => `https://site.test/${name}`;
const nameOf = tab => tab.url.split('/').pop();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

let browser;
let Sync, Collections, Tabs, Capture, Restore, storage;

/** Starts the service worker, or starts it again: nothing that was in memory is left. */
async function startWorker() {
  browser.removeListeners();
  storage?.closeDB();
  jest.resetModules();
  Sync = await import('../services/execution/ProgressiveSyncService.js');
  Collections = await import('../services/execution/CollectionService.js');
  Tabs = await import('../services/execution/TabService.js');
  Capture = await import('../services/execution/CaptureWindowService.js');
  Restore = await import('../services/execution/RestoreCollectionService.js');
  storage = { ...await import('../services/utils/storage-queries.js'), ...await import('../services/utils/db.js') };
}

/** Waits until all changes are saved. */
const saved = () => wait(DELAY * 6);

async function save(windowId, name, settings = {}) {
  const { collection } = await Capture.captureWindow({ windowId, metadata: { name } });
  await Collections.updateCollectionSettings(collection.id, { syncDebounceMs: DELAY, ...settings });
  await Sync.trackCollection(collection.id);
  await saved();
  return collection.id;
}

/** What a collection holds: page names in order, folders with their size, and notes. */
async function contents(collectionId) {
  const collection = await storage.getCompleteCollection(collectionId);
  const tabs = [...collection.tabs].sort((a, b) => a.position - b.position);
  return {
    active: collection.isActive,
    tabs: tabs.map(nameOf),
    folders: collection.folders.map(folder => `${folder.name}(${folder.tabs.length})`),
    notes: tabs.filter(tab => tab.note).map(tab => `${nameOf(tab)}: ${tab.note}`)
  };
}

async function addNote(collectionId, name, note) {
  const { tabs } = await storage.getCompleteCollection(collectionId);
  await Tabs.updateTab(tabs.find(tab => nameOf(tab) === name).id, { note });
}

beforeEach(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  globalThis.indexedDB = new IDBFactory();
  browser = createFakeBrowser();
  Object.assign(browser.chrome.runtime, { sendMessage: async () => {}, getURL: path => `chrome-extension://id/${path}` });
  globalThis.chrome = browser.chrome;
  await startWorker();
});

afterEach(async () => {
  await saved();
  browser.removeListeners();
  storage.closeDB();
  jest.restoreAllMocks();
});

describe('Tracking an open collection', () => {
  test('saves opened, closed, browsed, moved, pinned and grouped tabs', async () => {
    const { id: windowId, tabIds } = browser.openWindow([url('a'), url('b'), url('c'), url('d')]);
    const id = await save(windowId, 'Work');

    await chrome.tabs.create({ windowId, url: url('new') });
    await chrome.tabs.remove(tabIds[0]);
    await chrome.tabs.update(tabIds[1], { url: url('browsed'), title: 'Browsed' });
    await chrome.tabs.update(tabIds[2], { pinned: true });
    await chrome.tabs.move(tabIds[3], { index: 0 });
    const groupId = await chrome.tabs.group({ tabIds: [tabIds[1]], createProperties: { windowId } });
    await chrome.tabGroups.update(groupId, { title: 'Reading', color: 'red' });
    await saved();

    const { tabs, folders, metadata } = await storage.getCompleteCollection(id);
    expect(await contents(id)).toEqual({ active: true, tabs: ['d', 'browsed', 'c', 'new'], folders: ['Reading(1)'], notes: [] });
    expect(tabs.find(tab => nameOf(tab) === 'browsed').title).toBe('Browsed');
    expect(tabs.filter(tab => tab.isPinned).map(nameOf)).toEqual(['c']);
    expect(folders[0].color).toBe('red');
    expect(metadata).toMatchObject({ tabCount: 4, folderCount: 1 });
  });

  test('changes nothing while tracking is turned off, also after the worker was restarted', async () => {
    const { id: windowId, tabIds } = browser.openWindow([url('a'), url('b'), url('c')]);
    const id = await save(windowId, 'Fixed', { trackingEnabled: false });

    await chrome.tabs.remove(tabIds[0]);
    await saved();
    expect((await contents(id)).tabs).toEqual(['a', 'b', 'c']);

    await startWorker();
    await chrome.tabs.remove(tabIds[1]);
    await saved();
    expect((await contents(id)).tabs).toEqual(['a', 'b', 'c']);
  });

  test('drops a change that is waiting to be saved when tracking is turned off', async () => {
    const { id: windowId, tabIds } = browser.openWindow([url('a'), url('b')]);
    const id = await save(windowId, 'Fixed', { syncDebounceMs: 100 });

    await chrome.tabs.remove(tabIds[0]);
    await Collections.updateCollectionSettings(id, { trackingEnabled: false }); // Even if sync is not told
    await wait(200);
    expect((await contents(id)).tabs).toEqual(['a', 'b']);
  });

  test('catches up with the window when tracking is turned on again', async () => {
    const { id: windowId, tabIds } = browser.openWindow([url('a'), url('b')]);
    const id = await save(windowId, 'Work', { trackingEnabled: false });
    await chrome.tabs.remove(tabIds[0]);

    await Collections.updateCollectionSettings(id, { trackingEnabled: true });
    await Sync.refreshSettings(id);
    await saved();
    expect((await contents(id)).tabs).toEqual(['b']);
  });

  test('saves changes although a page keeps changing its title', async () => {
    const { id: windowId, tabIds } = browser.openWindow([url('ticker'), url('b')]);
    const id = await save(windowId, 'Work', { syncDebounceMs: 60 });

    let count = 0;
    const ticker = setInterval(() => chrome.tabs.update(tabIds[0], { title: `(${count++})` }), 10);
    await chrome.tabs.create({ windowId, url: url('new') });
    await wait(300);
    const { tabs } = await contents(id);
    clearInterval(ticker);
    expect(tabs).toEqual(['ticker', 'b', 'new']);
  });

  test('saves a change that was made while the one before it was being saved', async () => {
    const { id: windowId } = browser.openWindow([url('a')]);
    const id = await save(windowId, 'Work');

    for (let i = 0; i < 25; i++) {
      await chrome.tabs.create({ windowId, url: url(i) });
      await wait(i % 7);
    }
    await saved();
    expect((await contents(id)).tabs).toEqual(['a', ...Array.from({ length: 25 }, (_, i) => String(i))]);
    expect(Sync.getSyncStatus(id).pendingChanges).toBe(0);
  });

  test('keeps the note of a tab that is suspended, browsed or moved', async () => {
    const { id: windowId, tabIds } = browser.openWindow([url('a'), url('b'), url('c')]);
    const id = await save(windowId, 'Work');
    await addNote(id, 'a', 'one');
    await addNote(id, 'b', 'two');
    await addNote(id, 'c', 'three');

    await chrome.tabs.discard(tabIds[0]);
    await chrome.tabs.update(tabIds[1], { url: url('b2') });
    await chrome.tabs.move(tabIds[2], { index: 0 });
    await saved();
    expect((await contents(id)).notes).toEqual(['c: three', 'a: one', 'b2: two']);
  });

  test('keeps the note of a tab that is suspended and shows another page right after', async () => {
    const { id: windowId, tabIds } = browser.openWindow([url('a'), url('b')]);
    const id = await save(windowId, 'Work', { syncDebounceMs: 80 });
    await addNote(id, 'b', 'two');

    const suspended = await chrome.tabs.discard(tabIds[1]);
    await chrome.tabs.update(suspended.id, { url: url('b2') });
    await wait(200);
    expect(await contents(id)).toMatchObject({ tabs: ['a', 'b2'], notes: ['b2: two'] });
  });

  test('does not add browser pages, and a tab that opens one keeps its address', async () => {
    const { id: windowId, tabIds } = browser.openWindow([url('a'), url('b')]);
    const id = await save(windowId, 'Work');

    await chrome.tabs.create({ windowId, url: 'chrome://newtab/' });
    await chrome.tabs.update(tabIds[1], { url: 'chrome://settings/' });
    await saved();
    expect((await contents(id)).tabs).toEqual(['a', 'b']);
  });

  test('keeps one folder per tab group after the worker was restarted', async () => {
    const { id: windowId, tabIds } = browser.openWindow([url('a'), url('b'), url('c')], { group: { title: 'Docs' }, grouped: 2 });
    const id = await save(windowId, 'Work');
    const [folder] = (await storage.getCompleteCollection(id)).folders;

    await startWorker();
    await chrome.tabs.update(tabIds[0], { title: 'x' });
    await saved();
    expect((await contents(id)).folders).toEqual(['Docs(2)']);

    await chrome.tabs.ungroup([tabIds[0], tabIds[1]]);
    await saved();
    expect(await contents(id)).toMatchObject({ tabs: ['a', 'b', 'c'], folders: [] });
    expect(folder.name).toBe('Docs');
  });

  test('a failed save is made up for by the next change', async () => {
    const { id: windowId } = browser.openWindow([url('a')]);
    const id = await save(windowId, 'Work');
    jest.spyOn(console, 'error').mockImplementation(() => {});

    jest.spyOn(chrome.tabs, 'query').mockRejectedValueOnce(new Error('Tabs cannot be queried right now'));
    await chrome.tabs.create({ windowId, url: url('b') });
    await saved();
    expect((await contents(id)).tabs).toEqual(['a']);

    await chrome.tabs.create({ windowId, url: url('c') });
    await saved();
    expect((await contents(id)).tabs).toEqual(['a', 'b', 'c']);
  });
});

describe('Two collections', () => {
  test('a tab that is moved to another window belongs to the collection there', async () => {
    const first = browser.openWindow([url('a1'), url('a2'), url('a3')]);
    const second = browser.openWindow([url('b1')]);
    const a = await save(first.id, 'A');
    const b = await save(second.id, 'B');

    await chrome.tabs.move(first.tabIds[0], { windowId: second.id, index: -1 });
    await saved();
    expect((await contents(a)).tabs).toEqual(['a2', 'a3']);
    expect((await contents(b)).tabs).toEqual(['b1', 'a1']);
  });

  test('using tabs of a closed collection in another window leaves it as it was', async () => {
    const first = browser.openWindow([url('a1'), url('a2')]);
    const second = browser.openWindow([url('b1')]);
    const a = await save(first.id, 'A');
    const b = await save(second.id, 'B');

    // Moving the last tab away closes the first window
    await chrome.tabs.move(first.tabIds[0], { windowId: second.id, index: -1 });
    await chrome.tabs.move(first.tabIds[1], { windowId: second.id, index: -1 });
    await saved();
    expect(await contents(a)).toMatchObject({ active: false, tabs: ['a1', 'a2'] });

    await chrome.tabs.update(first.tabIds[0], { url: url('browsed') });
    await chrome.tabs.remove(first.tabIds[1]);
    await saved();
    expect((await contents(a)).tabs).toEqual(['a1', 'a2']);
    expect((await contents(b)).tabs).toEqual(['b1', 'browsed']);
  });

  test('saving a window twice makes the new collection the open one', async () => {
    const { id: windowId, tabIds } = browser.openWindow([url('a'), url('b')]);
    const older = await save(windowId, 'Older');
    const newer = await save(windowId, 'Newer');

    await chrome.tabs.update(tabIds[0], { url: url('browsed') });
    await saved();
    expect(await contents(older)).toMatchObject({ active: false, tabs: ['a', 'b'] });
    expect(await contents(newer)).toMatchObject({ active: true, tabs: ['browsed', 'b'] });
  });
});

describe('Saving a window', () => {
  test('saves each tab once although pages change meanwhile', async () => {
    const names = Array.from({ length: 40 }, (_, i) => String(i));
    const { id: windowId, tabIds } = browser.openWindow(names.map(url));
    const ticker = setInterval(() => tabIds.slice(0, 5).forEach(id => chrome.tabs.update(id, { title: String(Math.random()) })), 5);

    const id = await save(windowId, 'Busy');
    await saved();
    clearInterval(ticker);
    expect((await contents(id)).tabs).toEqual(names);
  });

  test('saves a page that is still loading under the address that it loads', async () => {
    const { id: windowId, tabIds } = browser.openWindow([url('a'), '']);
    await chrome.tabs.update(tabIds[1], { pendingUrl: url('slow'), status: 'loading', title: '' });

    const id = await save(windowId, 'Work');
    expect((await contents(id)).tabs).toEqual(['a', 'slow']);
  });

  test('leaves nothing behind if it fails', async () => {
    const { id: windowId } = browser.openWindow([url('a'), url('b')]);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const uuid = jest.spyOn(crypto, 'randomUUID');
    uuid.mockReturnValueOnce('collection').mockReturnValueOnce('tab').mockReturnValueOnce({ notAKey: true });

    await expect(Capture.captureWindow({ windowId, metadata: { name: 'Work' } })).rejects.toThrow();
    expect(await storage.getAllCollections()).toEqual([]);
    expect(await storage.getTab('tab')).toBeFalsy();
  });
});

describe('Opening a collection', () => {
  async function saveAndClose(names) {
    const { id: windowId } = browser.openWindow(names.map(url), { group: { title: 'Docs', color: 'blue' }, grouped: 2 });
    const id = await save(windowId, 'Work');
    for (const name of names) await addNote(id, name, 'note');
    await chrome.windows.remove(windowId);
    await saved();
    return id;
  }

  test('closing the window keeps all tabs, and opening it brings them back', async () => {
    const id = await saveAndClose(['a', 'b', 'c', 'd']);
    const closed = await storage.getCompleteCollection(id);
    expect(await contents(id)).toMatchObject({ active: false, tabs: ['a', 'b', 'c', 'd'], folders: ['Docs(2)'] });
    expect(closed.tabs.some(tab => tab.tabId)).toBe(false);
    expect(closed.folders.some(folder => folder.groupId)).toBe(false);

    const { windowId, alreadyOpen } = await Restore.restoreCollection({ collectionId: id });
    await Sync.trackCollection(id);
    await saved();
    expect(alreadyOpen).toBe(false);
    expect(browser.view()).toEqual([expect.objectContaining({
      id: windowId,
      urls: ['a', 'b', 'c', 'd'].map(url),
      groups: [{ title: 'Docs', color: 'blue', size: 2 }]
    })]);
    expect(await contents(id)).toEqual({
      active: true,
      tabs: ['a', 'b', 'c', 'd'],
      folders: ['Docs(2)'],
      notes: ['a: note', 'b: note', 'c: note', 'd: note']
    });
  });

  test('opening it twice opens one window and keeps the notes', async () => {
    const id = await saveAndClose(['a', 'b', 'c']);

    const [first, second] = await Promise.all([1, 2].map(() => Restore.restoreCollection({ collectionId: id })));
    await Sync.trackCollection(id);
    await saved();
    const third = await Restore.restoreCollection({ collectionId: id });
    await saved();

    expect([second.windowId, third.windowId]).toEqual([first.windowId, first.windowId]);
    expect(third.alreadyOpen).toBe(true);
    expect(browser.view()).toHaveLength(1);
    expect(await contents(id)).toMatchObject({ tabs: ['a', 'b', 'c'], notes: ['a: note', 'b: note', 'c: note'] });
  });

  test('opens it again if its window is gone without a trace', async () => {
    const id = await saveAndClose(['a', 'b']);
    await Restore.restoreCollection({ collectionId: id });
    browser.closeAllWindows(); // As after a crash

    const { alreadyOpen } = await Restore.restoreCollection({ collectionId: id });
    expect(alreadyOpen).toBe(false);
    expect(browser.view()).toHaveLength(1);
    expect((await contents(id)).tabs).toEqual(['a', 'b']);
  });

  test('keeps a tab that could not be opened', async () => {
    const id = await saveAndClose(['a', 'b', 'c']);
    jest.spyOn(console, 'error').mockImplementation(() => {});
    browser.unopenableUrls.add(url('b'));

    await Restore.restoreCollection({ collectionId: id });
    await Sync.trackCollection(id);
    await saved();
    expect((await contents(id)).tabs.sort()).toEqual(['a', 'b', 'c']);
    expect((await contents(id)).notes).toHaveLength(3);
  });

  test('closing the window while a sync is due keeps all tabs', async () => {
    const names = Array.from({ length: 30 }, (_, i) => String(i));
    const { id: windowId, tabIds } = browser.openWindow(names.map(url));
    const id = await save(windowId, 'Work', { syncDebounceMs: 1 });

    const closing = chrome.windows.remove(windowId);
    for (let i = 29; i > 20; i--) {
      await chrome.tabs.update(tabIds[i], { title: 'x' });
    }
    await closing;
    await saved();
    expect(await contents(id)).toMatchObject({ active: false, tabs: names });
  });
});

describe('Closing the window of a collection', () => {
  const LONG = 5000; // Nothing is saved on its own during a test

  test('saves what was changed a moment ago', async () => {
    const { id: windowId, tabIds } = browser.openWindow([url('a'), url('b')]);
    const id = await save(windowId, 'Work', { syncDebounceMs: LONG });
    await addNote(id, 'b', 'keep');
    await chrome.tabs.create({ windowId, url: url('new') });
    await chrome.tabs.update(tabIds[1], { url: url('browsed') });

    expect(await Sync.closeWindow(windowId)).toEqual({ success: true });
    await saved();

    expect(browser.view()).toEqual([]);
    expect(await contents(id)).toEqual({ active: false, tabs: ['a', 'browsed', 'new'], folders: [], notes: ['browsed: keep'] });
  });

  test('also works right after the worker was started', async () => {
    const { id: windowId } = browser.openWindow([url('a')]);
    const id = await save(windowId, 'Work', { syncDebounceMs: LONG });
    await chrome.tabs.create({ windowId, url: url('new') });
    await startWorker();

    await Sync.closeWindow(windowId);
    await saved();

    expect((await contents(id)).tabs).toEqual(['a', 'new']);
  });

  test('its tabs are on the list of closed tabs only if the collection does not have them', async () => {
    const ClosedTabs = await import('../services/execution/ClosedTabsService.js');
    await ClosedTabs.initialize();
    const windowIds = ['tracked', 'fixed', 'none'].map(name => browser.openWindow([url(name)]).id);
    await save(windowIds[0], 'Tracked');
    await save(windowIds[1], 'Fixed', { trackingEnabled: false });

    for (const windowId of windowIds) await Sync.closeWindow(windowId, { closedBy: { type: 'user', time: Date.now() } });
    await saved();

    expect((await ClosedTabs.getClosedTabs()).map(nameOf).sort()).toEqual(['fixed', 'none']);
  });

  test('saves nothing while tracking is turned off', async () => {
    const { id: windowId } = browser.openWindow([url('a')]);
    const id = await save(windowId, 'Fixed', { trackingEnabled: false });
    await chrome.tabs.create({ windowId, url: url('new') });

    expect(await Sync.closeWindow(windowId)).toEqual({ success: true });
    await saved();

    expect(await contents(id)).toMatchObject({ active: false, tabs: ['a'] });
  });

  test('does not close the window if it cannot be saved', async () => {
    const { id: windowId } = browser.openWindow([url('a')]);
    await save(windowId, 'Work', { syncDebounceMs: LONG });
    await chrome.tabs.create({ windowId, url: url('new') });
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(browser.chrome.tabGroups, 'query').mockRejectedValueOnce(new Error('Disk is full'));

    expect(await Sync.closeWindow(windowId)).toEqual({ success: false, error: 'Disk is full' });

    expect(browser.view()).toHaveLength(1);
  });

  test('closes a window without a collection', async () => {
    const { id: windowId } = browser.openWindow([url('a')]);

    expect(await Sync.closeWindow(windowId)).toEqual({ success: true });

    expect(browser.view()).toEqual([]);
  });
});

describe('Restoring a backup with "Replace All Windows"', () => {
  const NAMES = Array.from({ length: 12 }, (_, i) => `t${i}`);
  const backup = { session: { windows: [], groups: [], tabs: [{ windowId: 'w1', url: url('restored') }] } };

  /** Closing tabs takes a while in Chrome, so that a sync falls in between */
  function closeSlowly() {
    const { remove } = chrome.tabs;
    chrome.tabs.remove = async ids => {
      await wait(DELAY / 2);
      return remove(ids);
    };
  }

  async function replaceAll() {
    const { importData } = await import('../services/ExportImportService.js');
    const result = await importData(backup, { scope: 'replace-all' }, { rules: [], settings: {} });
    await saved();
    return result;
  }

  test('an open collection keeps all its tabs, also those opened a moment ago', async () => {
    const { id: windowId } = browser.openWindow(NAMES.map(url));
    const id = await save(windowId, 'Work');
    closeSlowly();
    await chrome.tabs.create({ windowId, url: url('new') });

    expect(await replaceAll()).toMatchObject({ success: true, replacedExisting: true });

    expect(browser.allUrls()).toEqual([url('restored')]);
    expect(await contents(id)).toEqual({ active: false, tabs: [...NAMES, 'new'], folders: [], notes: [] });
  });

  test('what was open before is on the list of closed tabs, and comes back in its windows', async () => {
    const ClosedTabs = await import('../services/execution/ClosedTabsService.js');
    await ClosedTabs.initialize();
    browser.openWindow([url('a'), url('b')]);
    browser.openWindow([url('c'), url('d')]);

    await replaceAll();
    const closedTabs = await ClosedTabs.getClosedTabs();
    expect(closedTabs.map(nameOf)).toEqual(['a', 'b', 'c', 'd']);
    expect(new Set(closedTabs.map(tab => tab.closedBy.type))).toEqual(new Set(['import']));

    await ClosedTabs.reopenTabs(closedTabs.map(tab => tab.id));
    expect(browser.view().map(win => win.urls)).toEqual([[url('restored')], [url('a'), url('b')], [url('c'), url('d')]]);
  });

  test('a tab opened during the import stays open, and its window no longer belongs to the collection', async () => {
    const { id: windowId } = browser.openWindow(NAMES.map(url));
    const id = await save(windowId, 'Work');
    closeSlowly();

    const { create } = chrome.windows;
    chrome.windows.create = async options => {
      await chrome.tabs.create({ windowId, url: url('meanwhile') });
      return create(options);
    };
    await replaceAll();
    await chrome.tabs.create({ windowId, url: url('later') });
    await saved();

    expect(browser.allUrls()).toEqual(expect.arrayContaining([url('meanwhile'), url('later'), url('restored')]));
    expect(browser.allUrls()).toHaveLength(3);
    const { active, tabs } = await contents(id);
    expect(active).toBe(false);
    expect(tabs).toEqual(expect.arrayContaining(NAMES));
    expect(tabs).not.toContain('later');
  });
});

describe('Deleting a collection', () => {
  test('deletes all of its tabs, and later tabs are not filed under it', async () => {
    const { id: windowId } = browser.openWindow([url('a'), url('b'), url('c')], { group: { title: 'Docs' }, grouped: 1 });
    const id = await save(windowId, 'Old');

    await chrome.tabs.create({ windowId, url: url('d') }); // Not saved yet
    await Sync.untrackCollection(id);
    await Collections.deleteCollection(id);
    await chrome.tabs.create({ windowId, url: url('e') });
    await saved();

    await storage.withTransaction(['tabs', 'folders'], 'readonly', async tx => {
      const count = name => new Promise(resolve => { tx.objectStore(name).count().onsuccess = e => resolve(e.target.result); });
      expect(await Promise.all(['tabs', 'folders'].map(count))).toEqual([0, 0]);
    });
  });

  test('leftovers of collections deleted by earlier versions are removed, except tabs of a task', async () => {
    const id = await save(browser.openWindow([url('a')], { group: { title: 'Docs' }, grouped: 1 }).id, 'Kept');
    const tab = { title: 'x', position: 0, collectionId: 'deleted', url: url('x') };
    await storage.saveFolder({ id: 'lost folder', collectionId: 'deleted', name: 'x', color: 'blue', position: 0 });
    await storage.saveTab({ ...tab, id: 'lost', folderId: null });
    await storage.saveTab({ ...tab, id: 'lost in folder', folderId: 'lost folder' });
    await storage.saveTab({ ...tab, id: 'of a task', folderId: null });
    await storage.saveTask({ id: 'task', summary: 'x', status: 'open', priority: 'medium', collectionId: null, tabIds: ['of a task'], createdAt: 1 });

    expect(await storage.deleteOrphanedCollectionData()).toEqual({ folders: 1, tabs: 2 });
    expect(await storage.getTab('lost')).toBeFalsy();
    expect(await storage.getTab('of a task')).toBeTruthy();
    expect(await contents(id)).toMatchObject({ tabs: ['a'], folders: ['Docs(1)'] });
  });
});

describe('Notes of tabs that leave the window for a while', () => {
  let id, windowId, tabIds, SnoozeService;
  beforeEach(async () => {
    ({ id: windowId, tabIds } = browser.openWindow([url('a'), url('b'), url('c')]));
    id = await save(windowId, 'Research');
    await addNote(id, 'b', 'Read chapter 2');
    SnoozeService = await import('../services/execution/SnoozeService.js');
  });

  test('a snoozed tab stays in the collection, and is the same one when it comes back', async () => {
    const before = (await storage.getCompleteCollection(id)).tabs.find(tab => nameOf(tab) === 'b').id;

    await SnoozeService.snoozeTabs([tabIds[1]], Date.now() + 1000);
    await saved();
    const whileSnoozed = await contents(id);
    expect(whileSnoozed.tabs.sort()).toEqual(['a', 'b', 'c']);
    expect(whileSnoozed.notes).toEqual(['b: Read chapter 2']);

    await startWorker();
    SnoozeService = await import('../services/execution/SnoozeService.js');
    await Sync.initialize();
    await SnoozeService.wakeAllSnoozed();
    await saved();
    expect((await contents(id)).tabs.sort()).toEqual(['a', 'b', 'c']);
    const after = (await storage.getCompleteCollection(id)).tabs.find(tab => nameOf(tab) === 'b');
    expect(after).toMatchObject({ id: before, note: 'Read chapter 2', tabId: expect.any(Number) });
  });

  test('a tab that is closed is removed, as before', async () => {
    await chrome.tabs.remove(tabIds[1]);
    await saved();
    expect(await contents(id)).toMatchObject({ tabs: ['a', 'c'], notes: [] });
  });

  test('a tab that is moved out and comes back has its note, also if the worker was stopped', async () => {
    const other = browser.openWindow([url('x')]);
    await chrome.tabs.move(tabIds[1], { windowId: other.id, index: -1 });
    await saved();
    expect(await contents(id)).toMatchObject({ tabs: ['a', 'c'], notes: [] });

    await startWorker();
    await Sync.initialize();
    await chrome.tabs.move(tabIds[1], { windowId, index: 0 });
    await saved();
    expect(await contents(id)).toMatchObject({ tabs: ['b', 'a', 'c'], notes: ['b: Read chapter 2'] });
  });

  test('a tab that is moved to another collection takes its note along', async () => {
    const other = browser.openWindow([url('x')]);
    const otherId = await save(other.id, 'Later');

    await chrome.tabs.move(tabIds[1], { windowId: other.id, index: -1 });
    await saved();
    await saved();

    expect(await contents(id)).toMatchObject({ tabs: ['a', 'c'], notes: [] });
    expect(await contents(otherId)).toMatchObject({ tabs: ['x', 'b'], notes: ['b: Read chapter 2'] });
  });
});

describe('After a restart of Chrome', () => {
  let id;
  beforeEach(async () => {
    const { id: windowId } = browser.openWindow([url('a'), url('b'), url('c')], { group: { title: 'Group' }, grouped: 2 });
    browser.openWindow([url('x'), url('y')]);
    id = await save(windowId, 'Research');
    await addNote(id, 'b', 'Read chapter 2');
  });

  /** Ends Chrome and starts it again. All windows and tabs have new ids */
  async function restartChrome(openWindows = () => {}) {
    browser.removeListeners(); // Chrome is gone before the extension hears of it
    browser.closeAllWindows();
    await chrome.storage.session.clear();
    const windows = openWindows();
    await startWorker();
    const WindowService = await import('../services/execution/WindowService.js');
    await Sync.connectRestoredWindows();
    await WindowService.rebuildCollectionCache();
    await Sync.initialize();
    await saved();
    return windows;
  }

  test('a collection belongs to its window again, and changes in it are saved', async () => {
    const { id: windowId } = await restartChrome(() => {
      browser.openWindow([url('x'), url('y')]);
      return browser.openWindow([url('a'), url('b'), url('c')], { group: { title: 'Group' }, grouped: 2 });
    });
    await chrome.tabs.create({ windowId, url: url('d') });
    await saved();

    expect(await contents(id)).toEqual({
      active: true, tabs: ['a', 'b', 'c', 'd'], folders: ['Group(2)'], notes: ['b: Read chapter 2']
    });
    expect(await Restore.restoreCollection({ collectionId: id })).toMatchObject({ windowId, alreadyOpen: true });
  });

  test('also if Chrome still told that the windows were closed', async () => {
    const window2 = browser.openWindow([url('m'), url('n')]);
    const id2 = await save(window2.id, 'Second');
    const lateWrites = jest.spyOn(chrome.storage.local, 'set').mockResolvedValue(); // Chrome ends before they are stored
    for (const collectionId of [id, id2]) {
      await chrome.windows.remove((await storage.getCompleteCollection(collectionId)).windowId);
    }
    await saved();
    expect([(await contents(id)).active, (await contents(id2)).active]).toEqual([false, false]);
    lateWrites.mockRestore();

    await restartChrome(() => {
      browser.openWindow([url('m'), url('n')]);
      browser.openWindow([url('a'), url('b'), url('c')]);
    });
    expect(await contents(id)).toMatchObject({ active: true, tabs: ['a', 'b', 'c'], notes: ['b: Read chapter 2'] });
    expect(await contents(id2)).toMatchObject({ active: true, tabs: ['m', 'n'] });
  });

  test('a page that has changed its address on the way does not matter', async () => {
    await restartChrome(() => browser.openWindow([url('login'), url('b'), url('c')]));
    expect(await contents(id)).toMatchObject({ active: true, notes: ['b: Read chapter 2'] });
    expect((await contents(id)).tabs).toEqual(expect.arrayContaining(['a', 'b', 'c', 'login']));
  });

  test('without its window, the collection is closed, and keeps its tabs', async () => {
    await restartChrome(() => {
      browser.openWindow([url('x'), url('y')]);
      browser.openWindow([url('a'), url('1'), url('2'), url('3')]); // Has one of the pages
      browser.openWindow([url('a'), url('b'), url('c'), url('1'), url('2'), url('3'), url('4')]); // Has them all, and more others
    });
    expect(await contents(id)).toMatchObject({ active: false, tabs: ['a', 'b', 'c'] });
  });

  test('two collections with the same pages get a window each', async () => {
    const twin = browser.openWindow([url('a'), url('b'), url('c')]);
    const twinId = await save(twin.id, 'Twin');
    await restartChrome(() => [1, 2].forEach(() => browser.openWindow([url('a'), url('b'), url('c')])));

    const windowIds = await Promise.all([id, twinId].map(async each => (await storage.getCompleteCollection(each)).windowId));
    expect(new Set(windowIds).size).toBe(2);
    expect(windowIds.every(Boolean)).toBe(true);
  });

  test('a window that is opened again later is recognized, as after a crash', async () => {
    await restartChrome(() => browser.openWindow([url('start')]));
    expect(await contents(id)).toMatchObject({ active: false });

    const { id: windowId } = browser.openWindow([url('a'), url('b'), url('c')]);
    await wait(1200);
    await chrome.tabs.create({ windowId, url: url('d') });
    await saved();
    expect(await contents(id)).toMatchObject({ active: true, tabs: ['a', 'b', 'c', 'd'] });
  });

  test('a window is not taken for a collection that the user had closed', async () => {
    await Sync.closeWindow((await storage.getCompleteCollection(id)).windowId);
    await saved();
    await restartChrome(() => browser.openWindow([url('a'), url('b'), url('c')]));
    expect(await contents(id)).toMatchObject({ active: false });
  });
});

describe('compareWithWindow', () => {
  const open = (id, name, extra) => ({ id, url: url(name), title: name, index: 0, groupId: -1, pinned: false, status: 'complete', ...extra });
  const stored = (id, name, extra) => ({ id, url: url(name), title: name, position: 0, folderId: null, isPinned: false, collectionId: 'c', ...extra });
  const compare = data => compareWithWindow({ collectionId: 'c', folders: [], tabs: [], chromeTabs: [], chromeGroups: [], ...data });

  test('finds no changes if there are none', () => {
    const first = compare({
      chromeTabs: [open(1, 'a', { groupId: 9 }), open(2, 'b', { index: 1 })],
      chromeGroups: [{ id: 9, title: 'G', color: 'red', collapsed: false }]
    });
    const second = compare({
      folders: first.addedFolders,
      tabs: first.addedTabs,
      chromeTabs: [open(1, 'a', { groupId: 9 }), open(2, 'b', { index: 1 })],
      chromeGroups: [{ id: 9, title: 'G', color: 'red', collapsed: false }]
    });
    expect(second).toEqual({
      addedFolders: [], changedFolders: [], deletedFolderIds: [], addedTabs: [], changedTabs: [], deletedTabs: [], tabCount: 2, folderCount: 1
    });
  });

  test('merges tabs that an earlier version saved twice, and keeps the one with the note', () => {
    const changes = compare({
      tabs: [stored('x', 'a', { tabId: 1 }), stored('y', 'a', { tabId: 1, note: 'n' })],
      chromeTabs: [open(1, 'a')]
    });
    expect(changes).toMatchObject({ addedTabs: [], deletedTabs: [{ id: 'x' }], tabCount: 1 });
  });

  test('merges folders that an earlier version split or copied', () => {
    const changes = compare({
      folders: [{ id: 'empty', name: 'G', collectionId: 'c' }, { id: 'full', name: 'G', collectionId: 'c' }, { id: 'planned', name: 'Later', collectionId: 'c' }],
      tabs: [stored('x', 'a', { tabId: 1, folderId: 'full' })],
      chromeTabs: [open(1, 'a', { groupId: 9 })],
      chromeGroups: [{ id: 9, title: 'G', color: 'red', collapsed: false }]
    });
    expect(changes.addedFolders).toEqual([]);
    expect(changes.changedFolders).toMatchObject([{ id: 'full', groupId: 9 }]);
    expect(changes.deletedFolderIds).toEqual(['empty']); // "Later" was made by the user
  });

  test('two tabs with the same address stay two tabs', () => {
    const tabs = [stored('x', 'a', { tabId: 1, note: 'first' }), stored('y', 'a', { tabId: 2, note: 'second' })];
    expect(compare({ tabs, chromeTabs: [open(1, 'a'), open(2, 'a')] })).toMatchObject({ addedTabs: [], changedTabs: [], deletedTabs: [] });
    expect(compare({ tabs, chromeTabs: [open(2, 'a')] }).deletedTabs).toMatchObject([{ id: 'x' }]);
  });

  test('keeps title and favicon while the same page reloads', () => {
    const tabs = [stored('x', 'a', { tabId: 1, title: 'Page A', favicon: 'icon' })];
    expect(compare({ tabs, chromeTabs: [open(1, 'a', { title: 'site.test/a', status: 'loading' })] }).changedTabs).toEqual([]);
  });
});

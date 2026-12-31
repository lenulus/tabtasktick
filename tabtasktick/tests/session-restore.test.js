/**
 * Backups must bring back what they stored. These tests export from and import into a
 * stateful fake browser and assert on the windows, tabs and groups that end up open.
 */

import { jest } from '@jest/globals';
import { RULES_VERSION } from '../lib/migrate-rules.js';
import { createFakeBrowser, urls } from './utils/fake-browser.js';

const originalChrome = global.chrome;
const EXPORT_OPTIONS = { includeRules: false, includeSnoozed: false, includeSettings: false, includeStatistics: false, includeCollections: false };

let browser;
let ExportImportService;

const backUp = () => ExportImportService.exportData(EXPORT_OPTIONS, { rules: [], settings: {} });
const restore = (data, options = {}) => ExportImportService.importData(data, options, { rules: [], settings: {} });

beforeEach(async () => {
  ['log', 'warn', 'error'].forEach(level => jest.spyOn(console, level).mockImplementation(() => {}));
  browser = createFakeBrowser();
  global.chrome = browser.chrome;
  jest.resetModules();
  ExportImportService = await import('../services/ExportImportService.js');
});

afterEach(() => {
  global.chrome = originalChrome;
  jest.restoreAllMocks();
});

test('restores every window state and tab', async () => {
  const states = ['maximized', 'maximized', 'minimized', 'fullscreen', 'normal'];
  states.forEach((state, i) => browser.openWindow(urls(`w${i}`, i + 2), { state }));
  const data = await backUp();
  browser.closeAllWindows();

  const result = await restore(data);

  expect(result).toMatchObject({ success: true, imported: { windows: 5, tabs: 20 }, failed: { tabs: 0 } });
  expect(browser.view().map(win => [win.state, win.urls]))
    .toEqual(states.map((state, i) => [state, urls(`w${i}`, i + 2)]));
});

test('restores a large group as one group with its name and color', async () => {
  browser.openWindow(urls('a', 25), { group: { title: 'Research', color: 'red' }, grouped: 23 });
  const data = await backUp();
  browser.closeAllWindows();

  await restore(data);

  expect(browser.view()[0]).toMatchObject({
    urls: urls('a', 25),
    groups: [{ title: 'Research', color: 'red', size: 23 }]
  });
});

test('keeps groups with the same or no title separate, and untitled ones untitled', async () => {
  const { id: windowId, tabIds } = browser.openWindow(urls('a', 6));
  await browser.chrome.tabs.group({ tabIds: tabIds.slice(0, 2), createProperties: { windowId } });
  await browser.chrome.tabs.group({ tabIds: tabIds.slice(2, 5), createProperties: { windowId } });
  const data = await backUp();
  browser.closeAllWindows();

  await restore(data);

  expect(browser.view()[0].groups.map(group => [group.title, group.size])).toEqual([['', 2], ['', 3]]);
});

test('reads group names from backups made before the title field existed', async () => {
  browser.openWindow(urls('a', 2), { group: { title: 'Work' }, grouped: 1 });
  const data = await backUp();
  data.session.groups.forEach(group => { delete group.title; });
  browser.closeAllWindows();

  await restore(data);

  expect(browser.view()[0].groups[0].title).toBe('Work');
});

test('reports failure and the count when tabs cannot be opened', async () => {
  browser.openWindow(urls('a', 4));
  const data = await backUp();
  browser.closeAllWindows();
  browser.unopenableUrls.add('https://a.test/3');

  const result = await restore(data);

  expect(result).toMatchObject({ success: false, imported: { tabs: 3 }, failed: { tabs: 1 } });
  expect(result.errors[0]).toContain('https://a.test/3');
});

test('restores tabs whose window is missing from the backup', async () => {
  browser.openWindow(urls('a', 2));
  const data = await backUp();
  data.session.windows = [];
  browser.closeAllWindows();

  expect((await restore(data)).imported).toMatchObject({ windows: 1, tabs: 2 });
});

test('skips browser pages without calling it a failure', async () => {
  browser.openWindow(['chrome://settings/', 'https://a.test/1']);
  browser.openWindow(['chrome://extensions/']);
  const data = await backUp();
  browser.closeAllWindows();

  const result = await restore(data);

  expect(result).toMatchObject({ success: true, imported: { windows: 1, tabs: 1 }, errors: [] });
  expect(result.warnings).toHaveLength(2);
});

test('current-window adds each source window in turn, in order', async () => {
  browser.openWindow(urls('a', 3));
  browser.openWindow(urls('b', 3));
  const data = await backUp();
  browser.closeAllWindows();
  browser.openWindow(['https://home.test/'], { focused: true });

  const result = await restore(data, { scope: 'current-window' });

  expect(result.imported.windows).toBe(0);
  expect(browser.view().map(win => win.urls)).toEqual([['https://home.test/', ...urls('a', 3), ...urls('b', 3)]]);
});

describe('replace-all', () => {
  async function backUpThenOpenOthers() {
    browser.openWindow(urls('a', 2), { state: 'maximized' });
    browser.openWindow(urls('b', 2));
    const data = await backUp();
    browser.closeAllWindows();
    browser.openWindow(urls('open', 2), { focused: true });
    browser.openWindow(urls('other', 1));
    return data;
  }

  test('ends with exactly the windows in the backup', async () => {
    const data = await backUpThenOpenOthers();

    const result = await restore(data, { scope: 'replace-all' });

    expect(result).toMatchObject({ success: true, replacedExisting: true });
    expect(browser.view().map(win => win.urls)).toEqual([urls('a', 2), urls('b', 2)]);
  });

  test('closes nothing when the backup is not fully restored', async () => {
    const data = await backUpThenOpenOthers();
    browser.unopenableUrls.add('https://b.test/1');

    const result = await restore(data, { scope: 'replace-all' });

    expect(result).toMatchObject({ success: false, replacedExisting: false });
    expect(browser.allUrls()).toEqual(expect.arrayContaining([...urls('open', 2), ...urls('other', 1)]));
  });

  test.each([
    ['is not a backup', { nonsense: true }],
    ['has a damaged tab list', { session: { tabs: 'broken' } }],
    ['is empty', { session: { tabs: [], windows: [], groups: [] } }]
  ])('closes nothing when the file %s', async (_, data) => {
    browser.openWindow(urls('open', 2));

    const result = await restore(data, { scope: 'replace-all' });

    expect(result.replacedExisting).toBe(false);
    expect(browser.allUrls()).toEqual(urls('open', 2));
  });

  test('keeps tabs opened while the import is running', async () => {
    const data = await backUpThenOpenOthers();
    const [{ id }] = browser.view();

    const importing = restore(data, { scope: 'replace-all' });
    await new Promise(resolve => setTimeout(resolve, 5));
    await browser.chrome.tabs.create({ windowId: id, url: 'https://new.test/' });
    await importing;

    expect(browser.allUrls()).toContain('https://new.test/');
  });
});

test('imported snoozed tabs join the ones already snoozed and are scheduled', async () => {
  const SnoozeService = await import('../services/execution/SnoozeService.js');
  const { tabIds } = browser.openWindow(urls('a', 2));
  const wakeAt = Date.now() + 60 * 60 * 1000;
  await SnoozeService.snoozeTabs([tabIds[0]], wakeAt + 1000);

  const result = await restore({
    session: {},
    extensionData: { snoozedTabs: [{ id: 'old', url: 'https://b.test/1', snoozeUntil: wakeAt }, { url: '' }] }
  });

  expect(result.imported.snoozed).toBe(1);
  expect(browser.storage.snoozedTabs.map(tab => tab.url)).toEqual(['https://a.test/1', 'https://b.test/1']);
  expect(browser.alarms.get('snooze_next_wake').scheduledTime).toBe(wakeAt);
});

describe('imported rules', () => {
  const rule = (id, name, domain, extra = {}) => ({
    id, name, enabled: true, trigger: { type: 'manual' },
    when: { all: [{ subject: 'domain', operator: 'equals', value: domain }] }, then: [{ action: 'close' }], ...extra
  });
  const summary = rules => rules.map(({ name, when }) => `${name}: ${when.all[0].value}`);

  /** Imports `backup` into a browser that has the rules `current`, as the background would. */
  async function importRules(backup, current, rulesVersion = RULES_VERSION) {
    let rules = structuredClone(current);
    const result = await ExportImportService.importData(
      { session: { tabs: [], windows: [], groups: [] }, extensionData: { rulesVersion, rules: structuredClone(backup) } },
      { importGroups: false }, { rules, settings: {} },
      async change => { rules = change(rules); }
    );
    expect(result.imported.rules).toBe(backup.length);
    expect(new Set(rules.map(({ id }) => id)).size).toBe(rules.length);
    return rules;
  }
  const sameName = [rule('r1', 'Close', 'news.test'), rule('r2', 'Close', 'shop.test'), rule('r3', 'Close', 'video.test')];

  test('that share a name are all restored', async () => {
    expect(await importRules(sameName, [])).toEqual(expect.arrayContaining(
      sameName.map(({ when }) => expect.objectContaining({ name: 'Close', when }))
    ));
  });

  test('replace the same rules, whatever these are called', async () => {
    const changed = sameName.map(r => ({ ...r, enabled: false, then: [{ action: 'group' }] })).reverse();

    const rules = await importRules(sameName, changed);

    expect(rules.map(({ id }) => id)).toEqual(['r3', 'r2', 'r1']);
    expect(summary(rules)).toEqual(['Close: video.test', 'Close: shop.test', 'Close: news.test']);
    expect(rules.every(r => r.enabled && r.then[0].action === 'close')).toBe(true);
  });

  test('are different ones if only their tab limits differ', async () => {
    const limited = { ...sameName[0], id: 'other', tabLimit: { count: 100, scope: 'all', onlyAsNeeded: true } };
    expect((await importRules([sameName[0]], [limited])).map(({ id, tabLimit }) => [id, tabLimit?.count])).toEqual([['other', 100], ['r1', undefined]]);
    expect((await importRules([{ ...limited, id: 'r9' }], [limited])).map(({ id }) => id)).toEqual(['other']);
  });

  test('leave another rule with the same name alone', async () => {
    const rules = await importRules([sameName[0]], [sameName[1]]); // r1 was deleted since the backup

    expect(summary(rules)).toEqual(['Close: shop.test', 'Close: news.test']);
  });

  test('leave a rule alone that has become another one since', async () => {
    const rules = await importRules([sameName[0]], [rule('r1', 'Group docs', 'docs.test')]);

    expect(summary(rules)).toEqual(['Group docs: docs.test', 'Close: news.test']);
  });

  test('of a backup from an older version are brought up to date', async () => {
    const template = {
      ...rule('r1', 'Close inactive social media tabs', 'x.com'), originalSampleId: 'sample_6',
      when: { all: [{ subject: 'category', operator: 'in', value: ['social'] }, { subject: 'age', operator: 'gt', value: 3600000 }] }
    };
    const early = { ...rule('r2', 'Early', 'x.com'), when: { eq: ['tab.domain', 'x.com'] } };

    const [updated, converted] = await importRules([template, early], [], 1);

    expect(updated.enabled).toBe(true);
    expect(updated.when.all.map(({ subject }) => subject)).toEqual(['category', 'last_access', 'active']);
    expect(converted).toMatchObject({ enabled: false, switchedOffByUpdate: true, when: { subject: 'domain', operator: 'eq', value: 'x.com' } });
  });

  test('are not doubled by importing them again', async () => {
    const once = await importRules(sameName, []);
    expect(await importRules(sameName, once)).toHaveLength(3);

    // Earlier versions gave imported rules new IDs
    const byEarlierVersion = sameName.map((r, i) => ({ ...r, id: `rule_${i}`, createdAt: 1, updatedAt: 2 }));
    expect(await importRules(sameName, byEarlierVersion)).toHaveLength(3);
  });

  test('twice in one backup, or without an ID, are all kept', async () => {
    const withoutId = { ...sameName[0], id: undefined };

    expect(await importRules([sameName[0], sameName[0], withoutId, withoutId], [])).toHaveLength(4);
  });
});

describe('restoring a backup in the browser that it is from', () => {
  const snooze = async (ids, options) => {
    const SnoozeService = await import('../services/execution/SnoozeService.js');
    return SnoozeService.snoozeTabs(ids, Date.now() + 3600000, options);
  };
  const backUpAll = () => ExportImportService.exportData({ ...EXPORT_OPTIONS, includeSnoozed: true }, { rules: [], settings: {} });
  const snoozedUrls = () => browser.storage.snoozedTabs.map(tab => tab.url);

  test('tabs that are still snoozed are not snoozed twice, however often it is restored', async () => {
    const { tabIds } = browser.openWindow(['https://a.test/1', 'https://a.test/1', 'https://a.test/2', 'https://a.test/open']);
    await snooze(tabIds.slice(0, 3));
    const data = await backUpAll();

    for (let i = 0; i < 2; i++) expect((await restore(data)).imported.snoozed).toBe(0);
    expect(snoozedUrls()).toHaveLength(3);
  });

  test('what is missing is added, also of the same page', async () => {
    const { tabIds } = browser.openWindow(['https://a.test/1', 'https://a.test/1', 'https://a.test/open']);
    await snooze(tabIds.slice(0, 2));
    const data = await backUpAll();
    const SnoozeService = await import('../services/execution/SnoozeService.js');
    await SnoozeService.deleteSnoozedTab(browser.storage.snoozedTabs[0].id);

    expect((await restore(data)).imported.snoozed).toBe(1);
    expect((await restore(data)).imported.snoozed).toBe(0);
    expect(snoozedUrls()).toEqual(['https://a.test/1', 'https://a.test/1']);
  });

  test('a tab whose time was changed since is the same one', async () => {
    const { tabIds } = browser.openWindow(['https://a.test/1', 'https://a.test/open']);
    await snooze(tabIds.slice(0, 1));
    const data = await backUpAll();
    const SnoozeService = await import('../services/execution/SnoozeService.js');
    await SnoozeService.rescheduleSnoozedTab(browser.storage.snoozedTabs[0].id, Date.now() + 7200000);

    expect((await restore(data)).imported.snoozed).toBe(0);
    expect(snoozedUrls()).toHaveLength(1);
  });

  test('tabs snoozed by an earlier version of the import are recognized', async () => {
    const { tabIds } = browser.openWindow(['https://a.test/1', 'https://a.test/open']);
    await snooze(tabIds.slice(0, 1));
    const data = await backUpAll();
    data.extensionData.snoozedTabs[0].id = 'the_id_that_it_had_before';

    expect((await restore(data)).imported.snoozed).toBe(0);
  });
});

test('a tab that is still loading is saved with its address', async () => {
  const { tabIds } = browser.openWindow(urls('a', 2));
  await browser.chrome.tabs.update(tabIds[1], { url: '', pendingUrl: 'https://slow.test/' });

  const data = await backUp();
  browser.closeAllWindows();
  await restore(data);

  expect(browser.allUrls()).toEqual(['https://a.test/1', 'https://slow.test/']);
});

describe('private windows', () => {
  let secret;
  beforeEach(async () => {
    browser.openWindow(urls('a', 2));
    secret = browser.openWindow(['https://secret.test/'], { group: { title: 'Hidden' }, grouped: 1 });
    await browser.chrome.windows.update(secret.id, { incognito: true });
    await browser.chrome.tabs.update(secret.tabIds[0], { incognito: true });
  });

  test.each(['json', 'csv', 'markdown'])('are not in a backup of everything (%s)', async format => {
    const data = JSON.stringify(await ExportImportService.exportData({ ...EXPORT_OPTIONS, format }, { rules: [], settings: {} }));
    expect(data).toContain('a.test');
    expect(data).not.toMatch(/secret|Hidden/);
  });

  test('are saved if the user asks for that window', async () => {
    const data = await ExportImportService.exportData({ ...EXPORT_OPTIONS, scope: 'current-window', currentWindowId: secret.id }, {});
    expect(data.session.tabs.map(tab => tab.url)).toEqual(['https://secret.test/']);
  });

  test('stay open when a backup replaces all windows', async () => {
    const data = await backUp();
    expect((await restore(data, { scope: 'replace-all' })).replacedExisting).toBe(true);
    expect(browser.allUrls().sort()).toEqual([...urls('a', 2), 'https://secret.test/']);
  });
});

describe('missing-tabs', () => {
  const group = (tabIds, windowId, properties) => browser.chrome.tabs.group({ tabIds, createProperties: { windowId } })
    .then(async id => { await browser.chrome.tabGroups.update(id, properties); return id; });
  const restoreMissing = (data, options) => restore(data, { scope: 'missing-tabs', ...options });
  const contents = () => browser.view().map(({ urls: pages, groups }) => [
    pages.map(page => page.slice(8)).join(' '), ...groups.map(({ title, color, size }) => `${title}, ${color}, ${size}`)
  ]);

  test('opens what was closed since the backup, each tab in its place and its group', async () => {
    const { id, tabIds } = browser.openWindow(['https://mail.test/', ...urls('a', 7)], { focused: true });
    await browser.chrome.tabs.update(tabIds[0], { pinned: true });
    await group(tabIds.slice(2, 5), id, { title: 'Work', color: 'red' });
    browser.openWindow(urls('b', 3));
    const data = await backUp();
    await browser.chrome.tabs.remove([tabIds[0], tabIds[1], tabIds[3], tabIds[7]]);

    expect(await restoreMissing(data)).toMatchObject({ success: true, imported: { windows: 0, tabs: 4, groups: 0 }, failed: { tabs: 0 }, warnings: [] });

    expect(contents()).toEqual([
      ['mail.test/ a.test/1 a.test/2 a.test/3 a.test/4 a.test/5 a.test/6 a.test/7', 'Work, red, 3'],
      ['b.test/1 b.test/2 b.test/3']
    ]);
    expect((await browser.chrome.tabs.query({ pinned: true })).map(tab => tab.url)).toEqual(['https://mail.test/']);
  });

  test('opens nothing if nothing is missing, however often', async () => {
    browser.openWindow(urls('a', 3), { group: { title: 'Work' }, grouped: 2 });
    const data = await backUp();
    const before = browser.view();

    for (let n = 0; n < 2; n++) {
      expect(await restoreMissing(data)).toMatchObject({ success: true, imported: { windows: 0, tabs: 0 }, errors: [], warnings: [] });
    }
    expect(browser.view()).toEqual(before);
  });

  test('opens a window that is gone as a window, with its name, and leaves the focus where it is', async () => {
    const { id } = browser.openWindow(urls('a', 3), { group: { title: 'Work', color: 'red' }, grouped: 2 });
    const { id: openId } = browser.openWindow(urls('b', 2), { focused: true });
    browser.storage = { windowNames: { [id]: 'Research' } };
    const data = await backUp();
    await browser.chrome.windows.remove(id);

    expect((await restoreMissing(data)).imported).toMatchObject({ windows: 1, tabs: 3, groups: 1 });

    expect(contents()).toEqual([['b.test/1 b.test/2'], ['a.test/1 a.test/2 a.test/3', 'Work, red, 2']]);
    const restored = (await browser.chrome.windows.getAll()).find(window => window.id !== openId);
    expect(browser.storage.windowNames).toMatchObject({ [restored.id]: 'Research' });
    expect((await browser.chrome.windows.getLastFocused()).id).toBe(openId);
  });

  test('finds a window by its pages, its groups by their names or tabs, and keeps what was opened since', async () => {
    const { id, tabIds } = browser.openWindow(urls('a', 8));
    await group(tabIds.slice(0, 2), id, { title: 'Work', color: 'red' });
    await group(tabIds.slice(2, 4), id, { title: 'Old name', color: 'blue' });
    await group(tabIds.slice(4, 6), id, { title: 'Gone', color: 'green' });
    const data = await backUp();

    // Chrome was started again: all IDs are new
    browser.closeAllWindows();
    browser.openWindow(urls('b', 5));
    const [n1, a2, n2, a3, n3, a7] = ['https://n.test/1', 'https://a.test/2', 'https://n.test/2', 'https://a.test/3', 'https://n.test/3', 'https://a.test/7'];
    const { id: newId, tabIds: newTabIds } = browser.openWindow([n1, a2, n2, a3, n3, a7]);
    await group([newTabIds[1]], newId, { title: 'Work', color: 'yellow' });
    await group([newTabIds[3]], newId, { title: 'New name', color: 'blue' });

    expect((await restoreMissing(data)).imported).toMatchObject({ windows: 0, tabs: 5, groups: 1 });

    expect(contents()[0]).toEqual(['b.test/1 b.test/2 b.test/3 b.test/4 b.test/5']);
    expect(contents()[1]).toEqual([
      'n.test/1 a.test/1 a.test/2 n.test/2 a.test/3 a.test/4 a.test/5 a.test/6 n.test/3 a.test/7 a.test/8',
      'Work, yellow, 2', 'New name, blue, 2', 'Gone, green, 2'
    ]);
  });

  test('leaves out groups if the user does not want them', async () => {
    const { tabIds } = browser.openWindow(urls('a', 4), { group: { title: 'Work', color: 'red' }, grouped: 3 });
    const data = await backUp();
    await browser.chrome.tabs.remove([tabIds[1], tabIds[2]]);

    await restoreMissing(data, { importGroups: false });
    expect(contents()).toEqual([['a.test/1 a.test/2 a.test/3 a.test/4', 'Work, red, 1']]);
  });

  test('says beforehand what it will do', async () => {
    const { tabIds } = browser.openWindow([...urls('a', 3), 'chrome://settings/'], { group: { title: 'Work' }, grouped: 1 });
    const { id } = browser.openWindow(urls('b', 2));
    browser.storage = { windowNames: { [id]: 'Research' } };
    const data = await backUp();
    await browser.chrome.windows.remove(id);
    await browser.chrome.tabs.remove(tabIds[1]);

    expect(await ExportImportService.getMissingTabs(data)).toEqual({
      total: 5, missing: 3, snoozed: 0,
      windows: [
        { name: expect.any(String), openWindowName: expect.any(String), tabs: [{ title: 'https://a.test/2', url: 'https://a.test/2' }] },
        { name: 'Research', openWindowName: null, tabs: urls('b', 2).map(url => ({ title: url, url })) }
      ]
    });
    expect((await restoreMissing(data)).imported.tabs).toBe(3);
    expect(await ExportImportService.getMissingTabs(data)).toMatchObject({ missing: 0, windows: [] });
  });

  test('never uses a private window, and tells what could not be opened', async () => {
    browser.openWindow(urls('a', 3));
    const data = await backUp();
    browser.closeAllWindows();
    browser.openWindow(urls('a', 2), { incognito: true });
    browser.unopenableUrls.add('https://a.test/2');

    const result = await restoreMissing(data);
    expect(result).toMatchObject({ success: false, imported: { windows: 1, tabs: 2 }, failed: { tabs: 1 } });
    expect(result.errors[0]).toContain('https://a.test/2');
    expect(contents()).toEqual([['a.test/1 a.test/2'], ['a.test/1 a.test/3']]);
  });

  test('a tab that cannot be opened does not keep the others from an open window', async () => {
    const { tabIds } = browser.openWindow(urls('a', 5));
    const data = await backUp();
    await browser.chrome.tabs.remove(tabIds.slice(1, 4));
    browser.unopenableUrls.add('https://a.test/3');

    expect(await restoreMissing(data)).toMatchObject({ success: false, imported: { tabs: 2 }, failed: { tabs: 1 } });
    expect(contents()).toEqual([['a.test/1 a.test/2 a.test/4 a.test/5']]);
  });
});

describe('without tabs', () => {
  const rule = { id: 'r1', name: 'Mail', enabled: false, trigger: { type: 'manual' }, when: { all: [] }, then: [] };
  const state = { rules: [rule], settings: { theme: 'dark' } };
  const read = (data, options) => {
    const target = { rules: [], settings: { theme: 'light', other: 1 } };
    const changeRules = async change => { target.rules = change(target.rules); };
    return ExportImportService.importData(data, options, target, changeRules).then(result => ({ result, target }));
  };

  test('a backup of the rules and settings has no page in it, and brings them back', async () => {
    browser.openWindow(urls('a', 3), { group: { title: 'Work' }, grouped: 1 });
    const data = await ExportImportService.exportData({ includeTabs: false, includeSnoozed: false, includeCollections: false }, state);
    expect(JSON.stringify(data)).not.toMatch(/a\.test|Work/);
    expect(data.session).toEqual({ summary: '0 windows, 0 tabs, 0 groups', windows: [], tabs: [], groups: [] });

    // Whatever the scope is, no window changes
    for (const scope of ['new-windows', 'missing-tabs', 'replace-all']) {
      const { result, target } = await read(data, { scope, importSettings: true });
      expect(result).toMatchObject({ success: true, imported: { tabs: 0, rules: 1, settings: true }, replacedExisting: false, warnings: [] });
      expect(target).toMatchObject({ rules: [{ id: 'r1' }], settings: { theme: 'dark', other: 1 } });
      expect(browser.allUrls()).toEqual(urls('a', 3));
    }
  });

  test('those of a file are not opened, and nothing is closed for them, if the user does not want them', async () => {
    browser.openWindow(urls('a', 3));
    const data = await ExportImportService.exportData({ includeSnoozed: false, includeCollections: false }, state);
    browser.closeAllWindows();
    browser.openWindow(urls('b', 2));

    const { result } = await read(data, { scope: 'replace-all', shouldImportTabs: false });
    expect(result).toMatchObject({ success: true, imported: { tabs: 0, windows: 0, rules: 1, settings: false }, replacedExisting: false, warnings: [] });
    expect(browser.allUrls()).toEqual(urls('b', 2));
  });

  test('a file that has only rules can be imported as well', async () => {
    const { result } = await read({ format: 'x', extensionData: { rules: [rule] } });
    expect(result).toMatchObject({ success: true, imported: { rules: 1 } });
    expect((await read({ format: 'x' })).result.success).toBe(false);
  });

  test('a document for people lists only what was asked for', async () => {
    browser.openWindow(urls('a', 3), { group: { title: 'Work' }, grouped: 1 });
    const read = async options => (await ExportImportService.exportData({ format: 'markdown', includeSnoozed: false, ...options }, { rules: [{ ...rule, enabled: true }] })).markdown;

    expect(await read({ includeTabs: false })).toMatch(/## Summary\n- \*\*Active Rules\*\*: 1\n\n## Active Rules\n1\. Mail/);
    const withoutGroups = await read({ includeGroups: false });
    expect(withoutGroups).not.toMatch(/Work|Group/);
    expect(withoutGroups).toMatch(/1\. .*a\.test\/1.*\n2\. .*a\.test\/2.*\n3\. .*a\.test\/3/);
  });
});

test('a backup without tab groups has the tabs, but not their groups', async () => {
  browser.openWindow(urls('a', 3), { group: { title: 'Work' }, grouped: 2 });
  const data = await ExportImportService.exportData({ ...EXPORT_OPTIONS, includeGroups: false }, {});
  expect(JSON.stringify(data)).not.toContain('Work');
  expect(data.session).toMatchObject({ groups: [], tabs: [{ groupId: null }, { groupId: null }, { groupId: null }] });
  const { csv } = await ExportImportService.exportData({ format: 'csv', includeGroups: false }, {});
  expect(csv).not.toContain('Work');
});

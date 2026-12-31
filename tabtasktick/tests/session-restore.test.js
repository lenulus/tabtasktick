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

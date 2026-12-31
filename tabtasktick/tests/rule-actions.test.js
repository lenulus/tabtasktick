/**
 * What rules do with the tabs that they match, in a browser with real windows and groups, and that
 * a preview names exactly the tabs that would change.
 */

import { runRules, previewRule, executeActions } from '../lib/engine.v2.services.js';
import { closesTabs, normalizeAction } from '../lib/action-validator.js';
import { moveTabsToWindow } from '../services/execution/TabActionsService.js';
import { getQuickOrganizePreview } from '../services/selection/selectQuickOrganize.js';
import { selectTabs, selectTabsInOwnGroups } from '../services/selection/selectTabs.js';
import { createFakeBrowser } from './utils/fake-browser.js';

let browser;

beforeEach(() => {
  browser = createFakeBrowser();
  globalThis.chrome = browser.chrome;
});

const onSite = value => ({ all: [{ subject: 'url', operator: 'contains', value }] });
const createRule = (then, when = onSite('.test')) => ({ id: 'r', name: 'My rule', enabled: true, when, then: [then].flat() });
const run = async rule => (await runRules([rule], { chrome })).rules[0]?.actions ?? [];
const preview = async rule => (await previewRule(rule, { chrome })).matches.map(tab => tab.id).sort();

/** Previews a rule and runs it. The preview has to name the tabs that are changed */
async function previewAndRun(rule) {
  const expected = await preview(rule);
  const actions = await run(rule);
  expect([...new Set(actions.filter(action => action.success).map(action => action.tabId))].sort()).toEqual(expected);
  return expected;
}

describe('"Move to window"', () => {
  test('moves all tabs to one new window and keeps their group together', async () => {
    browser.openWindow(['https://a.test/1', 'https://a.test/2', 'https://a.test/3', 'https://other.example/'],
      { group: { title: 'Work', color: 'red' }, grouped: 2 });
    const rule = createRule({ type: 'move_to_window', window_id: 'new' });

    expect(await previewAndRun(rule)).toHaveLength(3);

    expect(browser.view()).toMatchObject([
      { urls: ['https://other.example/'], groups: [] },
      { urls: ['https://a.test/1', 'https://a.test/2', 'https://a.test/3'], groups: [{ title: 'Work', color: 'red', size: 2 }] }
    ]);
  });

  test('leaves the tabs in their window when the rule runs again, and adds new ones', async () => {
    browser.openWindow(['https://a.test/1', 'https://other.example/']);
    const rule = createRule({ type: 'move_to_window' });
    await run(rule);
    const windowIds = browser.view().map(window => window.id);

    expect(await previewAndRun(rule)).toEqual([]);

    await chrome.tabs.create({ windowId: windowIds[0], url: 'https://a.test/2' });
    expect(await previewAndRun(rule)).toHaveLength(1);
    expect(browser.view()).toMatchObject([
      { id: windowIds[0], urls: ['https://other.example/'] },
      { id: windowIds[1], urls: ['https://a.test/1', 'https://a.test/2'] }
    ]);
  });

  test('moves tabs to the window that was used last', async () => {
    browser.openWindow(['https://a.test/1', 'https://other.example/1']);
    const { id } = browser.openWindow(['https://a.test/2', 'https://other.example/2'], { focused: true });

    expect(await previewAndRun(createRule({ type: 'move_to_window', window_id: 'current' }))).toHaveLength(1);
    expect(browser.view().find(window => window.id === id).urls)
      .toEqual(['https://a.test/2', 'https://other.example/2', 'https://a.test/1']);
  });

  test('a user who asks for a new window gets one', async () => {
    const { id, tabIds } = browser.openWindow(['https://a.test/1', 'https://a.test/2']);
    const { moved, unchanged } = await moveTabsToWindow(tabIds, { windowId: 'new' });
    expect({ moved, unchanged }).toEqual({ moved: tabIds, unchanged: [] });
    expect(browser.view()).toHaveLength(1);
    expect(browser.view()[0].id).not.toBe(id);
  });
});

describe('"Group tabs"', () => {
  test('by category uses the category of the website, and leaves unknown websites alone', async () => {
    browser.openWindow(['https://amazon.com/1', 'https://www.ebay.com/2', 'https://unknown.example/', 'https://unknown.example/2', 'https://github.com/']);

    expect(await previewAndRun(createRule({ type: 'group', group_by: 'category' }, onSite('https')))).toHaveLength(2);

    expect(browser.view()[0].groups).toMatchObject([{ title: 'Shopping', size: 2 }]);
  });

  test('by window makes one group in each window, named after the rule, and finds it again', async () => {
    const first = browser.openWindow(['https://a.test/1', 'https://b.test/1', 'https://other.example/']);
    browser.openWindow(['https://a.test/2', 'https://b.test/2']);
    const rule = createRule({ type: 'group', group_by: 'window' });

    expect(await previewAndRun(rule)).toHaveLength(4);
    expect(browser.view().map(({ groups }) => groups)).toMatchObject([[{ title: 'My rule', size: 2 }], [{ title: 'My rule', size: 2 }]]);

    await chrome.tabs.create({ windowId: first.id, url: 'https://c.test/' });
    expect(await previewAndRun(rule)).toHaveLength(1);
    expect(browser.view()[0].groups).toMatchObject([{ title: 'My rule', size: 3 }]);
  });

  test('with a name puts everything into one group', async () => {
    browser.openWindow(['https://a.test/', 'https://b.test/']);
    await previewAndRun(createRule({ type: 'group', group_by: 'domain', name: 'Both' }));
    expect(browser.view()[0].groups).toMatchObject([{ title: 'Both', size: 2 }]);
  });

  test('takes tabs out of any group if the rule does not protect groups', async () => {
    browser.openWindow(['https://a.test/1', 'https://b.test/1', 'https://a.test/2'], { group: { title: 'Research', color: 'red' }, grouped: 2 });
    expect(await previewAndRun(createRule({ type: 'group', group_by: 'domain' }))).toHaveLength(2);
    expect(browser.view()[0].groups.filter(({ size }) => size > 0)).toMatchObject([{ title: 'Research', size: 1 }, { title: 'a.test', size: 2 }]);
  });

  describe('leaves tabs in the groups that they are in, if the rule protects groups,', () => {
    const createProtectingRule = (...args) => ({ ...createRule(...args), flags: { keepGroups: true } });
    const byDomain = createProtectingRule({ type: 'group', group_by: 'domain' });
    const isShop = { all: [{ subject: 'category', operator: 'in', value: ['shopping'] }] };
    const shopping = { ...createProtectingRule({ type: 'group', name: 'Shopping' }, isShop), id: 's' };
    const groups = () => browser.view().flatMap(window => window.groups.filter(({ size }) => size > 0).map(({ title, size }) => `${title}: ${size}`));

    test('that the user has made', async () => {
      browser.openWindow(['https://a.test/1', 'https://b.test/1', 'https://a.test/2', 'https://a.test/3', 'https://a.test/4'],
        { group: { title: 'Research', color: 'red' }, grouped: 3 });
      expect(await previewAndRun(byDomain)).toHaveLength(2);
      expect(groups()).toEqual(['Research: 3', 'a.test: 2']);

      const nameless = browser.openWindow(['https://a.test/5', 'https://a.test/6'], { group: { title: '', color: 'red' }, grouped: 2 });
      expect(await previewAndRun(byDomain)).toEqual([]);
      expect(browser.view().find(window => window.id === nameless.id).groups).toMatchObject([{ title: '', size: 2 }]);
    });

    test.each([[[byDomain, shopping]], [[shopping, byDomain]]])('that another rule has made, in any order', async rules => {
      const byDomainEverywhere = rules.map(rule => (rule.id === 's' ? rule : { ...rule, when: { all: [] } }));
      browser.openWindow(['https://amazon.com/1', 'https://amazon.com/2', 'https://amazon.com/3', 'https://ebay.com/1', 'https://etsy.com/1']);
      for (const rule of byDomainEverywhere) await run(rule);
      const before = browser.view();
      expect(groups().length).toBeGreaterThan(0);

      for (const rule of [...byDomainEverywhere, ...byDomainEverywhere]) expect(await previewAndRun(rule)).toEqual([]);
      expect(browser.view()).toEqual(before);
    });

    test('but not in the group of another domain, where links open', async () => {
      browser.openWindow(['https://a.test/1', 'https://a.test/2', 'https://b.test/1', 'https://b.test/2'],
        { group: { title: 'a.test', color: 'red' }, grouped: 4 });
      expect(await previewAndRun(byDomain)).toHaveLength(2);
      expect(groups().sort()).toEqual(['a.test: 2', 'b.test: 2']);
    });

    test('unless the rule asks about groups', async () => {
      browser.openWindow(['https://a.test/1', 'https://a.test/2', 'https://b.test/1'], { group: { title: 'Later', color: 'red' }, grouped: 3 });
      const isLater = { all: [{ subject: 'group_name', operator: 'eq', value: 'Later' }] };
      expect(await previewAndRun(createProtectingRule({ type: 'group', name: 'Now' }, isLater))).toHaveLength(3);
      expect(groups()).toEqual(['Now: 3']);
    });
  });

  test('by something unknown fails instead of reporting success', async () => {
    browser.openWindow(['https://a.test/1', 'https://a.test/2']);
    expect(await previewAndRun(createRule({ action: 'group', by: 'mood' }))).toEqual([]);
    expect(await run(createRule({ action: 'group', by: 'mood' }))).toMatchObject([
      { success: false, error: 'Tabs cannot be grouped by "mood"' }, { success: false }
    ]);
  });
});

test('a preview of suspending leaves out the tabs that stay as they are', async () => {
  const { tabIds } = browser.openWindow(['https://a.test/1', 'https://a.test/2', 'https://a.test/3']);
  await chrome.tabs.update(tabIds[0], { active: true });
  await chrome.tabs.update(tabIds[1], { pinned: true, active: false });
  await chrome.tabs.update(tabIds[2], { active: false });
  expect(await previewAndRun({ ...createRule({ type: 'suspend' }), flags: { skipPinned: true } })).toEqual([tabIds[2]]);
  expect(await previewAndRun(createRule({ type: 'suspend' }))).toEqual([tabIds[1]]);
});

test('groups of the user are told from groups that are named after a domain', async () => {
  for (const title of ['Research', '', 'node.js', 'v1.5', 'Shop.com', 'github.com', 'news.bbc.co.uk', '192.168.0.1']) {
    browser.openWindow(['https://a.test/1'], { group: { title, color: 'red' }, grouped: 1 });
  }
  const own = await selectTabsInOwnGroups(await chrome.tabs.query({}));
  const titles = await Promise.all(own.map(async tab => (await chrome.tabGroups.query({})).find(group => group.id === tab.groupId).title));
  expect(titles).toEqual(['Research', '', 'node.js', 'v1.5', 'Shop.com']);
});

test('actions under older names are understood', () => {
  expect(normalizeAction({ action: 'group', by: 'domain' })).toEqual({ type: 'group', group_by: 'domain' });
  expect(normalizeAction({ action: 'group' })).toEqual({ type: 'group', group_by: 'domain' });
  expect(normalizeAction({ type: 'group', name: 'Shopping' })).toEqual({ type: 'group', name: 'Shopping' });
  expect(normalizeAction({ action: 'move', windowId: 5 })).toEqual({ type: 'move_to_window', window_id: 5 });
  expect(normalizeAction({ type: 'move_to_window' })).toEqual({ type: 'move_to_window', window_id: 'new' });
  expect(normalizeAction({ type: 'close' })).toEqual({ type: 'close' });
  expect(normalizeAction({ type: 'group', groupBy: 'category' })).toEqual({ type: 'group', group_by: 'category' });
  expect(normalizeAction({ type: 'group', groupName: 'Work' })).toEqual({ type: 'group', name: 'Work' });
  expect(normalizeAction({ type: 'snooze', snoozeMinutes: 90 })).toEqual({ type: 'snooze', for: '90m' });
  expect(normalizeAction({ type: 'snooze', duration: '2h' })).toEqual({ type: 'snooze', for: '2h' });
});

test('an action that fails for some tabs says so for these', async () => {
  const { tabIds } = browser.openWindow(['https://a.test/1', 'https://a.test/2']);
  const tabs = await chrome.tabs.query({});
  await chrome.tabs.remove(tabIds[1]);
  const results = await executeActions([{ action: 'pin' }], tabs, { chrome });
  expect(results).toMatchObject([{ tabId: tabIds[0], success: true }, { tabId: tabIds[1], success: false }]);
});

describe('Quick Organize', () => {
  test('counts what there is to do and changes nothing', async () => {
    const { tabIds } = browser.openWindow(['https://a.test/1', 'https://a.test/1', 'https://b.test/', 'chrome://settings/', 'https://c.test/']);
    const longAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
    for (const id of tabIds) await chrome.tabs.update(id, { active: id === tabIds[4], pinned: false, audible: id === tabIds[2], discarded: false, lastAccessed: longAgo });
    const before = browser.view();

    expect(await getQuickOrganizePreview()).toEqual({
      duplicates: 1,
      domainGroups: 1,
      inactiveTabIds: [tabIds[0], tabIds[1]], // b.test plays audio, c.test is active, and Chrome's own page could not be opened again
      unusedTabs: 3
    });
    expect(browser.view()).toEqual(before);
  });

  test('counts tabs in groups of the user only if these are not protected', async () => {
    browser.openWindow(['https://a.test/1', 'https://a.test/2', 'https://b.test/1', 'https://b.test/2'], { group: { title: 'Research', color: 'red' }, grouped: 2 });
    expect((await getQuickOrganizePreview({ protectGroups: true })).domainGroups).toBe(1);
    expect((await getQuickOrganizePreview({ protectGroups: false })).domainGroups).toBe(2);
  });

  test('selectTabs tells active tabs from others', async () => {
    const { tabIds } = browser.openWindow(['https://a.test/1', 'https://a.test/2']);
    await chrome.tabs.update(tabIds[0], { active: true });
    await chrome.tabs.update(tabIds[1], { active: false });
    expect((await selectTabs({ active: true })).map(tab => tab.id)).toEqual([tabIds[0]]);
    expect((await selectTabs({ active: false })).map(tab => tab.id)).toEqual([tabIds[1]]);
  });
});

test.each([
  [true, { then: [{ action: 'group' }, { action: 'close' }] }],
  [true, { then: [{ type: 'close-duplicates' }] }],
  [true, { actions: { action: 'close' } }], // As early versions stored it
  [false, { then: [{ action: 'snooze', for: '1h' }] }],
  [false, {}]
])('knows whether a rule closes tabs: %s for %j', (expected, rule) => {
  expect(closesTabs(rule)).toBe(expected);
});

/**
 * Rules with a tab limit: they act only while more tabs than the limit are open, on no more tabs than
 * needed, and never on tabs that are active or playing audio.
 */

import { runRules, previewRule } from '../lib/engine.v2.services.js';
import { measureTabLimit } from '../services/selection/tabLimit.js';
import { describeCountedTabs, describeLimitResult, describeTabLimit } from '../services/utils/tabLimitFormatter.js';
import { createFakeBrowser } from './utils/fake-browser.js';

const EVERY_TAB = { all: [] };
const NOW = Date.now();

const { i18n } = chrome;
let browser;

beforeEach(() => {
  browser = createFakeBrowser();
  globalThis.chrome = { ...browser.chrome, i18n };
});

const createRule = (action, tabLimit, when = EVERY_TAB) => ({
  id: 'r', name: 'My rule', enabled: true, when, then: [{ type: action }],
  tabLimit: { count: 5, scope: 'all', onlyAsNeeded: true, ...tabLimit }
});

/** Opens a window with pages that were last used the given number of hours ago. The first one is active */
async function openWindow(site, hours) {
  const { tabIds } = browser.openWindow(hours.map(n => `https://${site}.test/${n}`));
  for (const [index, id] of tabIds.entries()) {
    await chrome.tabs.update(id, { active: index === 0, createdAt: NOW - 100 * 3600000, lastAccessed: NOW - hours[index] * 3600000 });
  }
  return tabIds;
}

const getPages = async (filter = {}) => (await chrome.tabs.query(filter)).map(tab => tab.url.replace(/^https:\/\/|\.test/g, ''));

/** Previews a rule and runs it. The preview has to name the tabs that are changed */
async function previewAndRun(rule, context = {}) {
  const tabs = context.tabs ?? await chrome.tabs.query({});
  const preview = await previewRule(rule, { chrome, tabs, ...context });
  const { rules, errors } = await runRules([rule], { chrome, tabs, ...context });
  expect(errors).toEqual([]);

  const changed = (rules[0]?.actions ?? []).filter(action => action.success).map(action => action.tabId);
  expect(preview.matches.map(tab => tab.id).sort()).toEqual([...new Set(changed)].sort());
  return tabs.filter(tab => changed.includes(tab.id)).map(tab => tab.url.replace(/^https:\/\/|\.test/g, ''));
}

describe('all windows together', () => {
  test('closes as many as needed, wherever the ones are that were not used for longest', async () => {
    await openWindow('a', [1, 9, 2, 8]);
    await openWindow('b', [1, 7, 3, 4]);

    expect(await previewAndRun(createRule('close'))).toEqual(['a/9', 'a/8', 'b/7']);
    expect(await getPages()).toHaveLength(5);

    expect(await previewAndRun(createRule('close'))).toEqual([]);
  });

  test('does nothing at the limit', async () => {
    await openWindow('a', [1, 9, 2, 8, 5]);
    expect(await previewAndRun(createRule('close'))).toEqual([]);
  });

  test('closes only tabs that match, even if the limit is not met then', async () => {
    await openWindow('a', [1, 9, 2, 8]);
    await openWindow('b', [1, 7, 3, 4]);
    const isOnB = { all: [{ subject: 'url', operator: 'contains', value: 'b.test' }, { subject: 'last_access', operator: 'gt', value: '5h' }] };
    expect(await previewAndRun(createRule('close', {}, isOnB))).toEqual(['b/7']);
  });

  test('closes every tab that matches if the rule says so', async () => {
    await openWindow('a', [1, 9, 2, 8]);
    await openWindow('b', [1, 7, 3]);
    const isOld = { all: [{ subject: 'last_access', operator: 'gt', value: '5h' }] };
    expect(await previewAndRun(createRule('close', { count: 6, onlyAsNeeded: false }, isOld))).toEqual(['a/9', 'a/8', 'b/7']);
  });
});

test('each window: only windows with too many tabs lose some', async () => {
  await openWindow('a', [1, 9, 2, 8, 3]);
  await openWindow('b', [1, 30, 40]);
  await openWindow('c', [1, 5, 6, 7]);
  expect(await previewAndRun(createRule('close', { count: 3, scope: 'window' }))).toEqual(['a/9', 'a/8', 'c/7']);
});

test('protected pinned tabs, active tabs and tabs that play audio count, but stay', async () => {
  const [active, pinned, audible] = await openWindow('a', [50, 40, 30, 1, 2]);
  await chrome.tabs.update(pinned, { pinned: true });
  await chrome.tabs.update(audible, { audible: true });

  for (const [action, limit] of [['close', { count: 4 }], ['suspend', { count: 3 }], ['snooze', { count: 1, onlyAsNeeded: false }]]) {
    await previewAndRun({ ...createRule(action, limit), flags: { skipPinned: true } });
  }
  expect((await chrome.tabs.query({})).map(tab => [tab.id, Boolean(tab.discarded)])).toEqual([active, pinned, audible].map(id => [id, false]));
});

test('pinned tabs are closed like the others if the rule does not protect them', async () => {
  const [, pinned] = await openWindow('a', [1, 9, 2, 8]);
  await chrome.tabs.update(pinned, { pinned: true });
  expect(await previewAndRun(createRule('close', { count: 3 }))).toEqual(['a/9']);

  const isPinned = { all: [{ subject: 'pinned', operator: 'is', value: true }] };
  const [first] = await openWindow('b', [7, 1]);
  await chrome.tabs.update(first, { pinned: true, active: false });
  expect(await previewAndRun({ ...createRule('close', { count: 4 }, isPinned), flags: { skipPinned: true } })).toEqual(['b/7']);
});

test('tabs of which the last use is not known are the last ones to be closed', async () => {
  const [, unknown] = await openWindow('a', [1, 9, 2, 8]);
  await chrome.tabs.update(unknown, { lastAccessed: null, createdAt: null });
  expect(await previewAndRun(createRule('close', { count: 2 }))).toEqual(['a/2', 'a/8']);
});

test('open tabs that the rule must leave alone count as well', async () => {
  await openWindow('a', [1, 9, 2, 8]);
  const openTabs = await chrome.tabs.query({});
  const tabs = openTabs.filter(tab => !tab.url.endsWith('/9')); // The user has opened it again
  expect(await previewAndRun(createRule('close', { count: 3 }), { tabs, openTabs })).toEqual(['a/8']);
});

describe('suspending', () => {
  test('has a limit for the tabs that are not suspended, so it ends', async () => {
    await openWindow('a', [1, 9, 2, 8]);
    await openWindow('b', [1, 7, 3, 4]);

    expect(await previewAndRun(createRule('suspend'))).toEqual(['a/9', 'a/8', 'b/7']);
    expect(await getPages({ discarded: true })).toEqual(['a/9', 'a/8', 'b/7']);

    expect(await previewAndRun(createRule('suspend'))).toEqual([]);
  });

  test('older rules call it "discard"', async () => {
    await openWindow('a', [1, 9, 2, 8]);
    expect(await previewAndRun(createRule('discard', { count: 3 }))).toEqual(['a/9']);
    expect(await previewAndRun(createRule('discard', { count: 3 }))).toEqual([]);
  });
});

test('snoozing passes over tabs that could not come back', async () => {
  await openWindow('a', [1, 9, 2, 8]);
  const [, , file] = await openWindow('b', [1, 7, 90]);
  await chrome.tabs.update(file, { url: 'file:///home/notes.txt' });

  expect(await previewAndRun(createRule('snooze'))).toEqual(['a/9', 'a/8']);
  expect(await getPages()).toEqual(['a/1', 'a/2', 'b/1', 'b/7', 'file:///home/notes.txt']);
});

describe('duplicates', () => {
  const isDuplicate = { all: [{ subject: 'duplicate', operator: 'is', value: true }] };

  /** Two pages with three copies each, and one that is open once */
  async function openCopies() {
    const tabIds = await openWindow('a', [1, 2, 3, 4, 5, 6, 7]);
    const urls = ['https://once.test/', ...Array(3).fill('https://x.test/'), ...Array(3).fill('https://y.test/')];
    for (const [index, id] of tabIds.entries()) await chrome.tabs.update(id, { url: urls[index], createdAt: NOW - (10 - index) * 3600000 });
  }

  test.each(['close', 'close-duplicates'])('"%s" closes no more copies than needed, and never the last one', async action => {
    await openCopies();
    expect(await previewAndRun(createRule(action, { count: 6 }, isDuplicate))).toEqual(['y/']); // The oldest x and y stay
    expect(await previewAndRun(createRule(action, { count: 1 }, isDuplicate))).toEqual(['x/', 'x/', 'y/']);
    expect((await getPages()).sort()).toEqual(['once/', 'x/', 'y/']);
  });

  test('a copy that the user is looking at stays, and the other one as well if the rule keeps it', async () => {
    const [active, other] = await openWindow('a', [1, 9]);
    for (const [id, createdAt] of [[active, NOW], [other, NOW - 1000]]) await chrome.tabs.update(id, { url: 'https://x.test/', createdAt });
    expect(await previewAndRun(createRule('close-duplicates', { count: 1 }, isDuplicate))).toEqual([]);
  });
});

test('actions that leave the number of tabs as it is are for every tab that matches', async () => {
  await openWindow('a', [1, 9, 2]);
  await openWindow('b', [1, 7]);
  expect(await previewAndRun(createRule('mute', { count: 2, scope: 'window' }))).toEqual(['a/1', 'a/9', 'a/2']);
  expect(await previewAndRun(createRule('mute', { count: 5 }))).toEqual([]);
});

test.each([undefined, null, '', 'many', NaN])('a limit without a number (%p) is never exceeded', async count => {
  await openWindow('a', [1, 9, 2]);
  expect(await previewAndRun(createRule('close', { count }))).toEqual([]);
});

test('says how many tabs and windows are over the limit', async () => {
  await openWindow('a', [1, 2, 3, 4]);
  const [, suspended] = await openWindow('b', [1, 2, 3]);
  await openWindow('c', [1]);
  await chrome.tabs.discard(suspended);
  const openTabs = await chrome.tabs.query({});
  const measure = (action, limit) => measureTabLimit(createRule(action, limit), openTabs);

  expect(measure('close', { count: 5 })).toMatchObject({ tabs: 8, windows: 3, tooMany: 3 });
  expect(measure('close', { count: 2, scope: 'window' })).toMatchObject({ tabs: 8, windows: 3, windowsOver: 2, tooMany: 3 });
  expect(measure('suspend', { count: 2, scope: 'window' })).toMatchObject({ tabs: 7, windows: 3, windowsOver: 1, tooMany: 2 });
  expect(measure('close', { count: 8 }).tooMany).toBe(0);
});

describe('in words', () => {
  const describeResult = (action, limit, affectedCount, measured) => (
    describeLimitResult(createRule(action, limit), { affectedCount, tabLimit: { tabs: 8, windows: 3, windowsOver: 1, tooMany: 3, ...measured } })
  );

  test('what the rule would do now', () => {
    expect(describeResult('close', {}, 3)).toBe('You have 8 tabs open. This rule would close 3 tabs now.');
    expect(describeResult('close-duplicates', {}, 1)).toBe('You have 8 tabs open. This rule would close 1 tab now. There are not enough tabs that match to get back to the limit.');
    expect(describeResult('close', { onlyAsNeeded: false }, 1)).toBe('You have 8 tabs open. This rule would close 1 tab now.');
    expect(describeResult('snooze', { scope: 'window' }, 3)).toBe('1 of your 3 windows is over this limit. This rule would snooze 3 tabs now.');
    expect(describeResult('suspend', {}, 3)).toBe('8 of your tabs are not suspended. This rule would suspend 3 tabs now.');
    expect(describeResult('group', {}, 2)).toBe('You have 8 tabs open. This rule would change 2 tabs now.');
    expect(describeResult('close', {}, 0, { tooMany: 0 })).toBe('You have 8 tabs open. This rule would do nothing now.');
    expect(describeLimitResult({ ...createRule(), then: [] }, { affectedCount: 0, tabLimit: { tabs: 8, tooMany: 3 } })).toBe('You have 8 tabs open.');
  });

  test('the limit itself, and which tabs count', () => {
    expect(describeTabLimit(createRule('close'))).toBe('more than 5 tabs in all windows together · as many as needed');
    expect(describeTabLimit(createRule('snooze', { scope: 'window', onlyAsNeeded: false }))).toBe('more than 5 tabs in one window · every tab that matches');
    expect(describeTabLimit(createRule('group'))).toBe('more than 5 tabs in all windows together');
    const protecting = action => ({ ...createRule(action), flags: { skipPinned: true } });
    expect(describeCountedTabs(protecting('close'))).toMatch(/^Every open tab counts. Pinned tabs/);
    expect(describeCountedTabs(protecting('suspend'))).toMatch(/^Tabs that are suspended already do not count. Pinned tabs/);
    expect(describeCountedTabs(createRule('close'))).toMatch(/^Every open tab counts. Active tabs/);
    expect(describeCountedTabs(createRule('group'))).toBe('Every open tab counts.');
  });
});

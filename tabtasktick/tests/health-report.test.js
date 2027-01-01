/**
 * What the health report suggests, with the real rules engine on an in-memory browser, and what the
 * rules did in the last days. tests/e2e/health-report.spec.js checks the page in Chrome.
 */

import { jest } from '@jest/globals';
import { getHealthReport, getSuggestedRule, getTemplatePreviews } from '../services/selection/healthReport.js';
import { getRuleTemplates } from '../services/utils/ruleTemplates.js';
import { isSameValue } from '../services/utils/sameValue.js';
import { addResults, getResults, removeResults } from '../services/execution/RuleResultsService.js';
import { previewRule } from '../lib/engine.v2.services.js';
import { createFakeBrowser } from './utils/fake-browser.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const SETTINGS = { skipPinnedByDefault: true, keepGroupsByDefault: true };

let browser;

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  browser = createFakeBrowser();
  globalThis.chrome = browser.chrome;
});
afterEach(() => jest.restoreAllMocks());

const getTemplate = (id, options) => getRuleTemplates(options).find(template => template.id === id);

/** A template as it is stored after the user has added it */
function store(templateId, changes = {}) {
  return { ...getTemplate(templateId), description: undefined, id: 'mine', originalSampleId: templateId, enabled: true, ...changes };
}

/** Opens a window, with tabs that were not used for the given time. Each can have more details */
function openWindow(pages, options) {
  const { id, tabIds } = browser.openWindow(pages.map(([url]) => url), options);
  return Promise.all(pages.map(([, unusedFor = 0, details], index) => (
    chrome.tabs.update(tabIds[index], { lastAccessed: Date.now() - unusedFor, ...details })
  ))).then(() => ({ id, tabIds }));
}

async function getReport(options = {}) {
  const tabs = await chrome.tabs.query({});
  return getHealthReport({
    tabs,
    rules: [],
    settings: SETTINGS,
    preview: rule => previewRule(rule, { tabs, openTabs: tabs, chrome }),
    ...options
  });
}

describe('suggestions', () => {
  test('there are none for tidy tabs', async () => {
    await openWindow([['https://a.test/1'], ['https://b.test/1']]);
    expect(await getReport()).toEqual({ tabs: 2, windows: 1, suggestions: [] });
  });

  test('duplicates count only within a window, and the rule closes the older ones', async () => {
    const { tabIds } = await openWindow([['https://a.test/1'], ['https://b.test/'], ['https://a.test/1'], ['https://a.test/1']]);
    await openWindow([['https://a.test/1'], ['https://c.test/']]);
    const { suggestions: [duplicates, ...others], windows } = await getReport();
    expect(windows).toBe(2);
    expect(duplicates).toMatchObject({ id: 'duplicates', isStored: false, isHidden: false });
    expect(duplicates.tabs.map(tab => tab.id)).toEqual([tabIds[0], tabIds[2]]);
    expect(others.map(({ id }) => id)).toEqual(['groups']);
  });

  test('leftover meetings, AI chats, media and articles, each with what the list shows', async () => {
    await openWindow([
      ['https://us02web.zoom.us/j/83945612345#success', HOUR],
      ['https://meet.google.com/abc-defg-hij', HOUR], // The call may still be going on
      ['https://claude.ai/chat/1', 8 * DAY],
      ['https://chatgpt.com/c/2', 2 * DAY],
      ['https://courses.test/lesson/4', 2 * DAY, { playedFor: 20 * 60 * 1000, quietSince: Date.now() - 2 * DAY }],
      ['https://radio.test/', 2 * DAY, { playedFor: 2 * DAY, quietSince: Date.now() - 2 * HOUR }], // Until two hours ago
      ['https://chat.test/', 2 * DAY, { playedFor: 0, quietSince: Date.now() - 2 * DAY }],
      ['https://medium.com/@a/b', 9 * DAY]
    ]);
    const { suggestions } = await getReport();
    expect(suggestions.map(({ id, tabs }) => [id, tabs.map(tab => tab.url)])).toEqual([
      ['meetings', ['https://us02web.zoom.us/j/83945612345#success']],
      ['aiChats', ['https://claude.ai/chat/1']],
      ['media', ['https://courses.test/lesson/4']],
      ['articles', ['https://medium.com/@a/b']]
    ]);
    const [{ tabs: [meeting] }] = suggestions;
    expect(meeting).toMatchObject({ title: 'https://us02web.zoom.us/j/83945612345#success', meeting: 'app' });
    expect(Date.now() - meeting.lastUsed).toBeGreaterThanOrEqual(HOUR);
  });

  test('unused tabs only if there are ten, because one more or less makes no difference', async () => {
    const pages = Array.from({ length: 9 }, (_, i) => [`https://site${i}.test/`, 2 * DAY]);
    await openWindow(pages);
    expect((await getReport()).suggestions).toEqual([]);
    await openWindow([['https://site10.test/', 2 * DAY]]);
    expect((await getReport()).suggestions).toMatchObject([{ id: 'unused', tabs: { length: 10 } }]);
  });

  test('tabs that were not used for 30 days, but not those that are in front or were used since', async () => {
    const { tabIds } = await openWindow([
      ['https://a.test/', 31 * DAY],
      ['https://b.test/', 29 * DAY],
      ['https://c.test/', 31 * DAY, { leftAt: Date.now() - 2 * DAY }], // Read for a month, so to speak
      ['https://d.test/', 90 * DAY],
      ['https://e.test/', 40 * DAY, { pinned: true }],
      ['https://f.test/', 40 * DAY, { active: true }]
    ]);
    const { suggestions } = await getReport();
    expect(suggestions.map(({ id, tabs }) => [id, tabs.map(tab => tab.id)])).toEqual([['oldTabs', [tabIds[0], tabIds[3]]]]);
  });

  test('pages of Chrome only if there are three', async () => {
    await openWindow([['chrome://extensions/', HOUR], ['chrome://newtab/', HOUR], ['chrome://settings/passwords', 10 * 60 * 1000], ['https://a.test/']]);
    expect((await getReport()).suggestions).toEqual([]);
    await openWindow([['chrome://downloads/', HOUR], ['https://b.test/']]);
    expect((await getReport()).suggestions).toMatchObject([
      { id: 'chromePages', tabs: [{ url: 'chrome://extensions/' }, { url: 'chrome://newtab/' }, { url: 'chrome://downloads/' }] }
    ]);
  });

  test('groups: each website once, and in how many windows it gets a group', async () => {
    await openWindow([['https://a.test/1'], ['https://a.test/2'], ['https://a.test/3'], ['https://b.test/1']]);
    await openWindow([['https://b.test/2'], ['https://b.test/3'], ['https://b.test/4'], ['https://a.test/4'], ['https://a.test/5']]);
    const [{ id, groups, tabs }] = (await getReport()).suggestions;
    expect(id).toBe('groups');
    expect(tabs).toHaveLength(8);
    expect(groups).toEqual([ // One tab of b.test is alone in its window
      { name: 'a.test', url: 'https://a.test/1', tabs: 5, windows: 2 },
      { name: 'b.test', url: 'https://b.test/2', tabs: 3, windows: 1 }
    ]);
  });

  test('pinned tabs and tabs in groups are left out as long as the settings protect them', async () => {
    const { tabIds } = await openWindow([['https://a.test/1'], ['https://a.test/1'], ['https://a.test/2'], ['https://a.test/3']], { group: { title: 'Mine' }, grouped: 4 });
    await chrome.tabs.update(tabIds[0], { pinned: true });
    await chrome.tabs.update(tabIds[1], { pinned: true });
    expect((await getReport()).suggestions).toEqual([]);
    const settings = { skipPinnedByDefault: false, keepGroupsByDefault: false };
    expect((await getReport({ settings })).suggestions.map(({ id }) => id)).toContain('duplicates');
  });

  test('says which ones the user has hidden', async () => {
    await openWindow([['https://a.test/1'], ['https://a.test/1']]);
    expect((await getReport({ hidden: ['duplicates'] })).suggestions).toMatchObject([{ id: 'duplicates', isHidden: true }]);
  });
});

describe('the tab limit', () => {
  const openTabs = count => openWindow(Array.from({ length: count }, (_, i) => [`https://site${i}.test/`, i * HOUR]));

  test('is suggested above 100 tabs, with those that were not used for longest', async () => {
    const { tabIds } = await openTabs(103);
    const limit = (await getReport()).suggestions.find(({ id }) => id === 'tabLimit');
    expect(limit).toMatchObject({ limit: 100, ruleName: getTemplate('limit_tabs').name });
    expect(limit.tabs.map(tab => tab.id)).toEqual(tabIds.slice(-3).reverse());
  });

  test('stays on the page while the user looks for the right number', async () => {
    await openTabs(12);
    const getLimit = async tabLimit => (await getReport({ tabLimit })).suggestions.find(({ id }) => id === 'tabLimit');
    expect(await getLimit(undefined)).toBeUndefined();
    expect(await getLimit(10)).toMatchObject({ limit: 10, tabs: { length: 2 }, description: getTemplate('limit_tabs', { tabLimit: 10 }).description });
    expect(await getLimit(20)).toMatchObject({ limit: 20, tabs: [] });
  });
});

describe('the rule of a suggestion', () => {
  const suggest = (id, rules, options) => getSuggestedRule(id, { rules, settings: SETTINGS, ...options });

  test('is the template, with what the settings protect', () => {
    const { rule, isStored } = suggest('duplicates', []);
    expect(isStored).toBe(false);
    expect(rule).toMatchObject({ originalSampleId: 'sample_2', enabled: true, flags: { skipPinned: true, keepGroups: true } });
    expect(rule).not.toHaveProperty('id');
    expect(rule).not.toHaveProperty('description');
  });

  test('is the one that the user has already, if it is off', () => {
    const stored = store('sample_2', { enabled: false, name: 'My own name', flags: { skipPinned: false } });
    expect(suggest('duplicates', [stored])).toMatchObject({ isStored: true, rule: { ...stored, enabled: true } });
  });

  test('is recognized although Chrome sorts the fields of what it stores', () => {
    const { when, then: [{ keep, ...action }] } = getTemplate('sample_2');
    const [{ subject, operator, value }] = when.all;
    const sorted = store('sample_2', { enabled: false, when: { all: [{ value, operator, subject }] }, then: [{ keep, ...action }] });
    expect(suggest('duplicates', [sorted])).toMatchObject({ isStored: true });
  });

  test('there is none if it is on, or if the user has changed what it does', () => {
    expect(suggest('duplicates', [store('sample_2')])).toBeNull();
    expect(suggest('duplicates', [store('sample_2', { enabled: false, then: [{ type: 'close' }] })])).toBeNull();
    expect(suggest('groups', [store('sample_2')])).not.toBeNull();
  });

  test('a stored tab limit keeps its number and its name until the user chooses another number', () => {
    const limited = count => ({ tabLimit: { ...getTemplate('limit_tabs').tabLimit, count }, name: getTemplate('limit_tabs', { tabLimit: count }).name });
    const stored = store('limit_tabs', { enabled: false, ...limited(60) });
    expect(suggest('tabLimit', [stored]).rule).toMatchObject(limited(60));
    expect(suggest('tabLimit', [stored], { tabLimit: 70 }).rule).toMatchObject({ id: 'mine', ...limited(70) });
    const renamed = { ...stored, name: 'Not too many' };
    expect(suggest('tabLimit', [renamed], { tabLimit: 70 }).rule).toMatchObject({ name: 'Not too many', tabLimit: { count: 70 } });
  });
});

test('the templates say what they would do now, with what the settings protect', async () => {
  await openWindow([
    ['https://a.test/1'], ['https://a.test/1'], ['https://b.test/1', 0, { pinned: true }], ['https://b.test/1', 0, { pinned: true }],
    ['https://claude.ai/chat/1'], ['https://chatgpt.com/c/1']
  ]);
  const tabs = await chrome.tabs.query({});
  const preview = rule => previewRule(rule, { tabs, openTabs: tabs, chrome });
  const getPreviews = settings => getTemplatePreviews({ settings, preview });

  const previews = await getPreviews(SETTINGS);
  expect(previews.map(({ id }) => id)).toEqual(getRuleTemplates().map(({ id }) => id));
  expect(previews).toContainEqual({ id: 'sample_2', action: 'close-duplicates', tabs: 1 });
  expect(previews).toContainEqual({ id: 'group_ai_chats', action: 'group', tabs: 2 });
  expect(previews).toContainEqual({ id: 'close_ai_chats', action: 'close', tabs: 0 }); // Not old enough

  const withPinned = await getPreviews({ ...SETTINGS, skipPinnedByDefault: false });
  expect(withPinned).toContainEqual({ id: 'sample_2', action: 'close-duplicates', tabs: 2 });
});

describe('what the rules did', () => {
  const rule = { id: 'r1', name: 'Close old tabs' };
  const setDay = date => jest.spyOn(Date, 'now').mockImplementation(() => new Date(`${date}T12:00:00`).getTime());

  test('adds up seven days, and forgets the rest', async () => {
    setDay('2030-05-01');
    await addResults(rule, { close: 5 });
    setDay('2030-05-02');
    await addResults(rule, { close: 1 });
    setDay('2030-05-08');
    await Promise.all([addResults(rule, { close: 2 }), addResults(rule, { close: 1, group: 4 }), addResults(rule, {})]);
    await addResults({ id: 'r2', name: 'Group' }, { group: 20 });
    expect(await getResults([rule])).toEqual([
      { ruleId: 'r2', name: 'Group', counts: { group: 20 } },
      { ruleId: 'r1', name: 'Close old tabs', counts: { close: 4, group: 4 } }
    ]);
    expect(Object.keys(browser.storage.ruleResults)).toEqual(['2030-05-02', '2030-05-08']);
  });

  test('uses the name that the rule has now, or had last', async () => {
    setDay('2030-05-01');
    await addResults(rule, { close: 1 });
    setDay('2030-05-02');
    await addResults({ ...rule, name: 'Renamed' }, { close: 1 });
    expect(await getResults([])).toMatchObject([{ name: 'Renamed' }]);
    expect(await getResults([{ ...rule, name: 'Renamed again' }])).toMatchObject([{ name: 'Renamed again' }]);
  });

  test('takes back what was undone', async () => {
    await addResults(rule, { close: 3, group: 1 });
    await removeResults('r1', { close: 2 });
    expect(await getResults([rule])).toMatchObject([{ counts: { close: 1, group: 1 } }]);
    await removeResults('r1', { close: 1, group: 1 });
    await removeResults('unknown', { close: 1 });
    expect(await getResults([rule])).toEqual([]);
  });
});

test.each([
  [true, { a: 1, b: { c: [1, 2], d: 3 } }, { b: { d: 3, c: [1, 2] }, a: 1 }],
  [true, { a: 1, b: undefined }, { a: 1 }], // It is not stored
  [false, { a: [1, 2] }, { a: [2, 1] }],
  [false, { a: 1 }, { a: '1' }],
  [true, null, null],
  [true, undefined, undefined]
])('isSameValue: %s for %j and %j', (expected, a, b) => {
  expect(isSameValue(a, b)).toBe(expected);
});

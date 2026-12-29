/**
 * Which tabs a rule matches. Rules can close tabs, so a condition that is incomplete or that
 * cannot be checked must never match, and NOT must mean the opposite of the condition.
 */

import { jest } from '@jest/globals';
import { selectTabsMatchingRule } from '../services/selection/selectTabs.js';
import { UMBRELLA_CATEGORIES } from '../lib/domain-categories.js';
import { createTab } from './utils/tab-factory.js';

const HOUR = 60 * 60 * 1000;

let tabs;

beforeEach(() => {
  tabs = [
    createTab({ id: 1, url: 'https://github.com/keep', title: 'Keep this', lastAccessed: Date.now() - 5 * HOUR }),
    createTab({ id: 2, url: 'https://github.com/other', title: 'Other', groupId: 7, lastAccessed: Date.now() }),
    createTab({ id: 3, url: 'https://espn.com/', title: 'Scores', groupId: 8, mutedInfo: { muted: true }, windowId: 2 }),
    createTab({ id: 4, url: 'https://example.com/', title: 'Example', pinned: true, active: true, audible: true, index: 3 })
  ];
  global.chrome = {
    tabGroups: { query: jest.fn().mockResolvedValue([{ id: 7, title: 'Work' }, { id: 8, title: '' }]) }
  };
});

const matchIds = async (when, from = tabs) => {
  const matches = await selectTabsMatchingRule({ name: 'Test', when }, from, [{ id: 1 }, { id: 2 }]);
  return matches.map(tab => tab.id);
};

const condition = (subject, operator, value, not) => ({ subject, operator, value, ...(not && { not: true }) });

describe('NOT', () => {
  test('matches the tabs that the condition does not match', async () => {
    expect(await matchIds({ all: [condition('url', 'contains', '/keep')] })).toEqual([1]);
    expect(await matchIds({ all: [condition('url', 'contains', '/keep', true)] })).toEqual([2, 3, 4]);
  });

  test('works together with other conditions and in nested groups', async () => {
    expect(await matchIds({
      all: [condition('domain', 'eq', 'github.com'), condition('url', 'contains', '/keep', true)]
    })).toEqual([2]);
    expect(await matchIds({
      any: [{ all: [condition('pinned', 'is', false), condition('group', 'is', true, true)] }]
    })).toEqual([1]);
  });

  test('works in rules that still use the old "conditions" field', async () => {
    const rule = { name: 'Old', conditions: { all: [condition('url', 'contains', '/keep', true)] } };
    expect((await selectTabsMatchingRule(rule, tabs, [])).map(tab => tab.id)).toEqual([2, 3, 4]);
  });

  test('does not turn a condition that cannot be checked into a match', async () => {
    for (const unusable of [
      condition('url', 'contains', '', true),
      condition('url', 'regex', '(', true),
      condition('url', 'sounds_like', 'x', true),
      condition('no_such_thing', 'eq', 'x', true),
      { value: 'x', not: true }
    ]) {
      expect(await matchIds({ all: [unusable] })).toEqual([]);
    }
  });
});

describe('NONE groups', () => {
  test('match tabs for which no condition is true', async () => {
    expect(await matchIds({
      none: [condition('domain', 'eq', 'github.com'), condition('pinned', 'is', true)]
    })).toEqual([3]);
    expect(await matchIds({
      all: [condition('domain', 'eq', 'github.com'), { none: [condition('url', 'contains', '/keep')] }]
    })).toEqual([2]);
  });

  test('never match because of a condition that cannot be checked', async () => {
    expect(await matchIds({ none: [condition('url', 'contains', '')] })).toEqual([]);
    expect(await matchIds({ none: [condition('domain', 'eq', 'github.com'), condition('title', 'contains', ' ')] })).toEqual([]);
    expect(await matchIds({ none: [] })).toEqual([]);
  });
});

describe('Conditions the editor offers', () => {
  test.each([
    ['group', 'is', true, [2, 3]],
    ['group', 'is', false, [1, 4]],
    ['muted', 'is', true, [3]],
    ['muted', 'is', false, [1, 2, 4]],
    ['audible', 'is', true, [4]],
    ['active', 'is', false, [1, 2, 3]],
    ['pinned', 'is', false, [1, 2, 3]],
    ['window_id', 'eq', 2, [3]],
    ['window_id', 'neq', 2, [1, 2, 4]],
    ['index', 'gte', 1, [4]],
    ['domainCount', 'gte', 2, [1, 2]],
    ['group_name', 'eq', 'Work', [2]],
    ['group_name', 'contains', 'wor', [2]],
    ['title', 'notContains', 'o', [1, 4]],
    ['last_access', 'gt', '2h', [1]],
    ['last_access', 'lt', '2h', [2, 4]] // The active tab is in use now
  ])('%s %s %s', async (subject, operator, value, expected) => {
    expect(await matchIds({ all: [condition(subject, operator, value)] })).toEqual(expected);
  });

  test('a group name condition says nothing about tabs without a group', async () => {
    expect(await matchIds({ all: [condition('group_name', 'neq', 'Work')] })).toEqual([3]);
    expect(await matchIds({ all: [condition('group_name', 'notContains', 'Work')] })).toEqual([3]);
    expect(await matchIds({ all: [condition('group_name', 'contains', 'Work', true)] })).toEqual([3]);
  });

  test('groups are only looked up for rules that use their name', async () => {
    await matchIds({ all: [condition('group', 'is', true)] });
    expect(chrome.tabGroups.query).not.toHaveBeenCalled();
  });

  test('how a tab was opened is not known, so "origin" never matches', async () => {
    for (const operator of ['eq', 'neq']) {
      expect(await matchIds({ all: [condition('origin', operator, 'link')] })).toEqual([]);
      expect(await matchIds({ all: [condition('origin', operator, 'link', true)] })).toEqual([]);
    }
  });

  test('category "is not in" is the opposite of "is in"', async () => {
    expect(await matchIds({ all: [condition('category', 'in', ['dev'])] })).toEqual([1, 2]);
    expect(await matchIds({ all: [condition('category', 'nin', ['dev'])] })).toEqual([3, 4]);
  });

  test('a site is not "outside" a category that is one of its other categories', async () => {
    // espn.com is listed under sports first, and also under news
    expect(await matchIds({ all: [condition('category', 'in', ['sports'])] })).toEqual([3]);
    expect(await matchIds({ all: [condition('category', 'nin', ['news'])] })).toEqual([1, 2, 4]);
    expect(await matchIds({ all: [condition('category', 'in', ['news'], true)] })).toEqual([1, 2, 4]);
  });

  test('a category that is no site\'s first one matches its sites as well', async () => {
    const sites = [
      createTab({ id: 1, url: 'https://www.netflix.com/' }),
      createTab({ id: 2, url: 'https://github.com/' }),
      createTab({ id: 3, url: 'https://unknown.example/' })
    ];
    expect(UMBRELLA_CATEGORIES).toEqual(['entertainment']);
    expect(await matchIds({ all: [condition('category', 'in', ['entertainment'])] }, sites)).toEqual([1]);
    expect(await matchIds({ all: [condition('category', 'nin', ['entertainment'])] }, sites)).toEqual([2, 3]);
    expect(await matchIds({ all: [condition('category', 'in', ['entertainment', 'dev'])] }, sites)).toEqual([1, 2]);
  });

  test('a domain can be written with "www." or capitals', async () => {
    expect(await matchIds({ all: [condition('domain', 'eq', 'www.GitHub.com')] })).toEqual([1, 2]);
    expect(await matchIds({ all: [condition('domain', 'neq', 'www.GitHub.com')] })).toEqual([3, 4]);
    expect(await matchIds({ all: [condition('domain', 'notContains', 'www.github.com')] })).toEqual([3, 4]);
  });
});

describe('Blank and unusable values', () => {
  test.each([
    ['url', 'contains'], ['url', 'startsWith'], ['url', 'endsWith'], ['url', 'regex'],
    ['title', 'neq'], ['title', 'notContains'], ['domain', 'neq'],
    ['category', 'in'], ['category', 'nin'],
    ['pinned', 'is'], ['window_id', 'neq'], ['last_access', 'gte']
  ])('%s %s never matches without a value', async (subject, operator) => {
    for (const value of ['', '  ', null, undefined, []]) {
      expect(await matchIds({ all: [condition(subject, operator, value)] })).toEqual([]);
    }
  });

  test('a value of the wrong kind never matches', async () => {
    expect(await matchIds({ all: [condition('window_id', 'neq', 'abc')] })).toEqual([]);
    expect(await matchIds({ all: [condition('last_access', 'gte', 'h')] })).toEqual([]);
    expect(await matchIds({ all: [condition('muted', 'neq', 'maybe')] })).toEqual([]);
  });

  test('a blank condition does not stop the others in an ANY group', async () => {
    expect(await matchIds({ any: [condition('url', 'contains', ''), condition('url', 'contains', '/keep')] })).toEqual([1]);
  });

  test('a subject that does not exist never matches', async () => {
    expect(await matchIds({ all: [condition('tab_count', 'neq', 5)] })).toEqual([]);
    expect(await matchIds({ all: [condition('window.noSuchThing', 'neq', 5)] })).toEqual([]);
  });

  test('a rule without any conditions matches nothing', async () => {
    expect(await selectTabsMatchingRule({ name: 'Broken' }, tabs, [])).toEqual([]);
  });

  test('an explicitly empty ALL group still means every tab', async () => {
    expect(await matchIds({ all: [] })).toEqual([1, 2, 3, 4]);
  });

  test('the "when" field wins over a leftover empty "conditions" field', async () => {
    const rule = { name: 'Both', conditions: {}, when: { all: [condition('url', 'contains', '/keep')] } };
    expect((await selectTabsMatchingRule(rule, tabs, [])).map(tab => tab.id)).toEqual([1]);
  });
});

describe('Tabs that are still loading', () => {
  test('match nothing that depends on their page', async () => {
    const loading = [1, 2, 3].map(id => createTab({ id, url: '', title: '', pendingUrl: `https://site${id}.com/`, status: 'loading' }));

    for (const when of [
      { all: [condition('duplicate', 'is', true)] },
      { all: [condition('duplicate', 'is', false)] },
      { all: [condition('url', 'contains', '/keep', true)] },
      { all: [condition('domain', 'neq', 'github.com')] },
      { all: [condition('domainCount', 'gte', 2)] },
      { all: [condition('category', 'nin', ['news'])] },
      { none: [condition('title', 'contains', 'x')] }
    ]) {
      expect(await matchIds(when, loading)).toEqual([]);
    }
    expect(await matchIds({ all: [condition('pinned', 'is', false)] }, loading)).toEqual([1, 2, 3]);
  });
});

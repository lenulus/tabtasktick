// Tests for rule migration utilities

import { describe, test, expect } from '@jest/globals';
import { migrateRule, migrateAllRules, createDefaultRules, updateOldRules, RULES_VERSION } from '../lib/migrate-rules.js';
import { findConditionProblem } from '../services/selection/ruleConditions.js';
import { selectTabsMatchingRule } from '../services/selection/selectTabs.js';

describe('Rule Migration', () => {
  test('should migrate simple domain rule', () => {
    const oldRule = {
      id: 'rule1',
      name: 'Block Social Media',
      enabled: true,
      conditions: {
        type: 'domain',
        value: 'facebook.com'
      },
      actions: {
        type: 'close'
      },
      priority: 10
    };
    
    const newRule = migrateRule(oldRule);
    
    expect(newRule).toMatchObject({
      id: 'rule1',
      name: 'Block Social Media',
      enabled: true,
      when: { eq: ['tab.domain', 'facebook.com'] },
      then: [{ action: 'close' }],
      trigger: { on_action: true },
      priority: 10
    });
  });
  
  test('should migrate age condition', () => {
    const oldRule = {
      name: 'Close Old Tabs',
      conditions: {
        type: 'age',
        value: 120 // 120 minutes
      },
      actions: {
        type: 'close'
      }
    };
    
    const newRule = migrateRule(oldRule);
    
    expect(newRule.when).toEqual({ gte: ['tab.age', '120m'] });
  });
  
  test('should migrate duplicate condition', () => {
    const oldRule = {
      name: 'Remove Duplicates',
      conditions: {
        type: 'duplicate'
      },
      actions: {
        type: 'close',
        keepFirst: true
      }
    };
    
    const newRule = migrateRule(oldRule);
    
    expect(newRule.when).toEqual({ is: ['tab.isDupe', true] });
    expect(newRule.then).toEqual([{ 
      action: 'close',
      keepFirst: true
    }]);
  });
  
  test('should migrate group action with name', () => {
    const oldRule = {
      name: 'Group Work Tabs',
      conditions: {
        type: 'domain',
        value: 'github.com'
      },
      actions: {
        type: 'group',
        groupName: 'Work'
      }
    };
    
    const newRule = migrateRule(oldRule);
    
    expect(newRule.then).toEqual([{
      action: 'group',
      name: 'Work',
      createIfMissing: true
    }]);
  });
  
  test('should migrate snooze action', () => {
    const oldRule = {
      name: 'Snooze News',
      conditions: {
        type: 'url',
        operator: 'contains',
        value: 'news.com'
      },
      actions: {
        type: 'snooze',
        duration: '3h'
      }
    };
    
    const newRule = migrateRule(oldRule);
    
    expect(newRule.when).toEqual({ contains: ['tab.url', 'news.com'] });
    expect(newRule.then).toEqual([{
      action: 'snooze',
      for: '3h',
      wakeInto: 'same_window'
    }]);
  });
  
  test('should migrate periodic trigger', () => {
    const oldRule = {
      name: 'Periodic Cleanup',
      conditions: { type: 'duplicate' },
      actions: { type: 'close' },
      interval: 30 // 30 minutes
    };
    
    const newRule = migrateRule(oldRule);
    
    expect(newRule.trigger).toEqual({ repeat_every: '30m' });
  });
  
  test('should migrate immediate trigger', () => {
    const oldRule = {
      name: 'Immediate Group',
      conditions: { type: 'domain', value: 'gmail.com' },
      actions: { type: 'group' },
      immediate: true
    };
    
    const newRule = migrateRule(oldRule);
    
    expect(newRule.trigger).toEqual({ immediate: true });
    expect(newRule.flags.immediate).toBe(true);
  });
  
  test('should migrate composite conditions', () => {
    const oldRule = {
      name: 'Complex Rule',
      conditions: {
        type: 'composite',
        operator: 'and',
        conditions: [
          { type: 'domain', value: 'example.com' },
          { type: 'age', value: 60 }
        ]
      },
      actions: { type: 'close' }
    };
    
    const newRule = migrateRule(oldRule);
    
    expect(newRule.when).toEqual({
      all: [
        { eq: ['tab.domain', 'example.com'] },
        { gte: ['tab.age', '60m'] }
      ]
    });
  });
  
  test('should handle OR composite conditions', () => {
    const oldRule = {
      name: 'Either Or Rule',
      conditions: {
        type: 'composite',
        operator: 'or',
        conditions: [
          { type: 'domain', value: 'facebook.com' },
          { type: 'domain', value: 'twitter.com' }
        ]
      },
      actions: { type: 'close' }
    };
    
    const newRule = migrateRule(oldRule);
    
    expect(newRule.when).toEqual({
      any: [
        { eq: ['tab.domain', 'facebook.com'] },
        { eq: ['tab.domain', 'twitter.com'] }
      ]
    });
  });
  
  test('should preserve unknown fields', () => {
    const oldRule = {
      name: 'Custom Rule',
      conditions: { type: 'duplicate' },
      actions: { type: 'close' },
      customField: 'customValue',
      metadata: { created: '2023-01-01' }
    };
    
    const newRule = migrateRule(oldRule);
    
    expect(newRule.customField).toBe('customValue');
    expect(newRule.metadata).toEqual({ created: '2023-01-01' });
  });
  
  test('should generate ID if missing', () => {
    const oldRule = {
      name: 'No ID Rule',
      conditions: { type: 'duplicate' },
      actions: { type: 'close' }
    };
    
    const newRule = migrateRule(oldRule);
    
    expect(newRule.id).toBeDefined();
    expect(newRule.id).toMatch(/^rule_\d+_[a-z0-9]+$/);
  });
  
  test('should handle invalid rules gracefully', () => {
    const invalidRules = [
      {
        name: 'Invalid Rule 1',
        conditions: { type: 'unknown_type' },
        actions: { type: 'close' }
      },
      {
        name: 'Invalid Rule 2',
        conditions: { type: 'domain', value: 'test.com' },
        actions: { type: 'unknown_action' }
      }
    ];
    
    const migrated = migrateAllRules(invalidRules);
    
    expect(migrated).toHaveLength(2);
    expect(migrated[0].when).toBeDefined();
    expect(migrated[1].then).toBeDefined();
  });
  
  test('should convert hour intervals correctly', () => {
    const oldRule = {
      name: 'Hourly Check',
      conditions: { type: 'duplicate' },
      actions: { type: 'close' },
      interval: 120 // 2 hours
    };
    
    const newRule = migrateRule(oldRule);
    
    expect(newRule.trigger).toEqual({ repeat_every: '2h' });
  });
  
  test('should convert day intervals correctly', () => {
    const oldRule = {
      name: 'Daily Check',
      conditions: { type: 'duplicate' },
      actions: { type: 'close' },
      interval: 1440 // 1 day
    };
    
    const newRule = migrateRule(oldRule);
    
    expect(newRule.trigger).toEqual({ repeat_every: '1d' });
  });
});

describe('Default Rules', () => {
  test('should create valid default rules', () => {
    const defaults = createDefaultRules();
    
    expect(defaults).toBeInstanceOf(Array);
    expect(defaults.length).toBeGreaterThan(0);
    
    for (const rule of defaults) {
      expect(rule.id).toBeDefined();
      expect(rule.name).toBeDefined();
      expect(rule.when).toBeDefined();
      expect(rule.then).toBeDefined();
      expect(rule.trigger).toBeDefined();
    }
  });
  
  test('should include duplicate removal rule', () => {
    const defaults = createDefaultRules();
    const dupeRule = defaults.find(r => r.name === 'Close Duplicate Tabs');
    
    expect(dupeRule).toBeDefined();
    expect(dupeRule.when).toEqual({ is: ['tab.isDupe', true] });
    expect(dupeRule.then).toEqual([{ action: 'close' }]);
    expect(dupeRule.enabled).toBe(true);
  });
  
  test('should include gmail grouping rule', () => {
    const defaults = createDefaultRules();
    const gmailRule = defaults.find(r => r.name === 'Group Gmail Spawns');
    
    expect(gmailRule).toBeDefined();
    expect(gmailRule.when).toEqual({ eq: ['tab.origin', 'gmail'] });
    expect(gmailRule.trigger.immediate).toBe(true);
    expect(gmailRule.enabled).toBe(false);
  });
  
  test('should include news snoozing rule', () => {
    const defaults = createDefaultRules();
    const newsRule = defaults.find(r => r.name === 'Snooze Old News');
    
    expect(newsRule).toBeDefined();
    expect(newsRule.when.all).toBeDefined();
    expect(newsRule.when.all).toHaveLength(2);
    expect(newsRule.then[0].action).toBe('snooze');
  });
});

describe('updateOldRules', () => {
  const flags = { skipPinned: true, keepGroups: true }; // What rules left alone until version 1.4.17
  const updateTemplate = rule => updateOldRules([rule])[0];
  const HOUR = 60 * 60 * 1000;
  const isX = { subject: 'domain', operator: 'eq', value: 'x.com' };
  // As the template was before
  const installed = {
    id: 'r', name: 'Close inactive social media tabs', enabled: true, originalSampleId: 'sample_6',
    when: { all: [isX, { subject: 'age', operator: 'gt', value: HOUR }] }
  };

  test('the rule leaves the tab you are reading and tabs you used recently alone', async () => {
    const tab = (id, extra) => ({ id, url: `https://x.com/${id}`, windowId: 1, createdAt: Date.now() - 5 * HOUR, ...extra });
    const tabs = () => [
      tab(1, { active: true, lastAccessed: Date.now() - 3 * HOUR }), // Being read for three hours
      tab(2, { lastAccessed: Date.now() - HOUR / 6 }),
      tab(3, { lastAccessed: Date.now() - 2 * HOUR })
    ];
    const matches = async rule => (await selectTabsMatchingRule(rule, tabs(), [])).map(({ id }) => id);

    expect(await matches(installed)).toEqual([1, 2, 3]);
    expect(await matches(updateTemplate(installed))).toEqual([3]);
  });

  test('the limit is kept, and there is only one condition about active tabs', () => {
    const video = { ...installed, originalSampleId: 'sample_8', when: { all: [
      isX, { subject: 'active', operator: 'is', value: false }, { subject: 'age', operator: 'gt', value: HOUR / 2 }
    ] } };
    expect(updateTemplate(video)).toEqual({ ...video, flags, when: { all: [
      isX, { subject: 'last_access', operator: 'gt', value: '30m' }, { subject: 'active', operator: 'is', value: false }
    ] } });
  });

  test('rules of your own, other templates and updated rules stay the same', () => {
    const own = { ...installed, originalSampleId: undefined };
    const other = { ...installed, originalSampleId: 'sample_1' };
    const updated = updateTemplate(installed);
    for (const rule of [own, other, updated]) expect(updateTemplate(rule)).toEqual({ ...rule, flags });
  });

  test.each([['7d', '7d'], ['90m', '90m'], [String(HOUR), '60m'], [HOUR / 4, '15m']])(
    'a limit that was edited to %s means the same', (value, expected) => {
      const { when } = updateTemplate({ ...installed, when: { all: [isX, { subject: 'age', operator: 'gt', value }] } });
      expect(when.all[1]).toEqual({ subject: 'last_access', operator: 'gt', value: expected });
      expect(findConditionProblem(when.all[1])).toBeNull();
    }
  );

  test('a limit that was left blank matches nothing', async () => {
    const { when } = updateTemplate({ ...installed, when: { all: [{ subject: 'age', operator: 'gt', value: '' }] } });
    expect(findConditionProblem(when.all[0])).toBe('value');
  });

  test('rules that are up to date are never touched, also if a template was edited back to "Tab Age"', () => {
    const rules = [installed, { id: 'n', enabled: true, when: { none: [isX] } }];
    expect(updateOldRules(rules, RULES_VERSION)).toBe(rules);
  });

  describe('switches off rules that would act on tabs they left alone before', () => {
    const update = when => updateOldRules([{ id: 'r', name: 'R', enabled: true, when, then: [{ type: 'close' }] }])[0];
    const all = (...conditions) => ({ all: conditions });
    const c = (subject, operator, value) => ({ subject, operator, value });

    test.each([
      ['Category is not in', all(c('category', 'nin', ['dev']))],
      ['a NONE group', { none: [isX] }],
      ['NOT', all({ ...isX, not: true })],
      ['In Group', all(c('group', 'is', true))],
      ['Muted', all(isX, c('muted', 'is', true))],
      ['Group Name', all(c('group_name', 'eq', 'Work'))],
      ['Window ID', all(c('window_id', 'eq', 5))],
      ['Entertainment', all(c('category', 'in', ['entertainment']))],
      ['a domain with "www."', all(c('domain', 'eq', 'www.x.com'))],
      ['a duration that could not be read', all(c('last_access', 'gt', '1.5h'))],
      ['a group within another', { any: [isX, { all: [isX, c('muted', 'is', true)] }] }],
      ['a list', [isX]]
    ])('%s', (_, when) => {
      expect(update(when)).toEqual({ id: 'r', name: 'R', enabled: false, switchedOffByUpdate: true, when, then: [{ type: 'close' }], flags });
    });

    test.each([
      ['Domain', all(isX)],
      ['Tab Age', all(c('age', 'gt', '7d'))],
      ['Duplicate, Pinned and Audible', all(c('duplicate', 'is', true), c('pinned', 'is', false), c('audible', 'is', false))],
      ['Muted is false', all(c('muted', 'is', false))],
      ['other categories', { any: [c('category', 'in', ['news', 'social'])] }],
      ['an incomplete condition', all(c('category', 'nin', []), c('domain', 'neq', ''))]
    ])('but not %s', (_, when) => {
      expect(update(when).enabled).toBe(true);
    });

    test('but does not mark rules that are off anyway', () => {
      const rule = { id: 'r', enabled: false, when: { none: [isX] } };
      expect(updateOldRules([rule])).toEqual([{ ...rule, flags }]);
    });

    test('and never fails on rules that cannot be read', () => {
      const broken = [undefined, null, 5, 'x', {}, [], [null], { all: null }, { any: 'x' }, { none: null }, { all: [null, 7] },
        { eq: ['tab.domain', 'x'] }, { subject: 5 }, { subject: 'domain', operator: 'eq' }, { subject: 'constructor', operator: 'eq', value: 1 }];
      const rules = broken.flatMap(node => [{ enabled: true, when: node }, { enabled: true, conditions: node }, { enabled: true, when: node, conditions: node }]);
      expect(updateOldRules([...rules, ...rules.map(rule => ({ ...rule, originalSampleId: 'sample_6' }))])).toHaveLength(2 * rules.length);
    });
  });

  describe('converts what early versions wrote', () => {
    const c = (subject, operator, value) => ({ subject, operator, value });
    const MINUTE = 60 * 1000;
    const tabs = () => [
      { id: 1, url: 'https://www.reddit.com/r/a', title: 'Reddit', windowId: 1, pinned: false, groupId: -1, createdAt: Date.now() - 90 * MINUTE, lastAccessed: Date.now() - 90 * MINUTE },
      { id: 2, url: 'https://github.com/x', title: 'Code', windowId: 1, pinned: true, groupId: 4, createdAt: Date.now() - 90 * MINUTE, lastAccessed: Date.now() - 5 * MINUTE },
      { id: 3, url: 'https://github.com/x', title: 'Code', windowId: 1, pinned: false, groupId: -1, createdAt: Date.now() - 5 * MINUTE, lastAccessed: Date.now() - 5 * MINUTE }
    ];
    const getMatches = async rule => (await selectTabsMatchingRule(rule, tabs(), [])).map(({ id }) => id);

    test.each([
      [{ eq: ['tab.domain', 'github.com'] }, [2, 3]],
      [{ is: ['tab.isDupe', true] }, [2, 3]],
      [{ gte: ['tab.age', '60m'] }, [1, 2]],
      [{ gte: ['tab.age', '30 minutes'] }, [1, 2]],
      [{ gte: ['tab.countPerOrigin:domain', 2] }, [2, 3]],
      [{ regex: ['tab.url', 'reddit'] }, [1]],
      [{ all: [{ is: ['tab.isPinned', false] }, { any: [{ in: ['tab.category', ['dev']] }] }] }, [3]],
      [{ all: [c('tab.url', 'startsWith', 'https://github.com/')] }, [2, 3]],
      [{ type: 'domain', value: 'github.com' }, [2, 3]],
      [{ type: 'duplicate' }, [2, 3]],
      [{ type: 'domain_count', minCount: 2 }, [2, 3]],
      [{ type: 'age', value: 60 }, [1, 2]],
      [{ type: 'age', value: '1 hour' }, [1, 2]],
      [{ type: 'inactive', value: '30 minutes' }, [1]],
      [{ type: 'inactive', urlPatterns: ['reddit.com', 'github.com'], timeCriteria: { inactive: 60 } }, [1]],
      [{ type: 'age_and_domain', domains: ['github.com'], timeCriteria: { age: 60 } }, [2]],
      [{ type: 'url_pattern', pattern: '^https://github' }, [2, 3]],
      [{ type: 'category', categories: ['social'] }, [1]],
      [{ type: 'pinned', value: 'true' }, [2]],
      [{ type: 'grouped', value: 'false' }, [1, 3]],
      [{ type: 'title', operator: 'contains', value: 'code' }, [2, 3]],
      [{ type: 'composite', operator: 'or', conditions: [{ type: 'pinned', value: 'true' }, { type: 'domain', value: 'reddit.com' }] }, [1, 2]]
    ])('%j', async (old, expected) => {
      const rules = [
        { id: 'r', enabled: true, when: old, then: [{ action: 'close' }], trigger: { immediate: true } },
        { id: 'r', enabled: true, conditions: old, actions: { type: 'close' }, trigger: { immediate: true } }
      ];
      for (const rule of rules) {
        expect(await getMatches(rule)).toEqual([]); // Nobody could tell what it would do
        const [converted] = updateOldRules([rule]);
        expect(await getMatches({ ...converted, flags: {} })).toEqual(expected);
        expect(converted).toMatchObject({ enabled: false, switchedOffByUpdate: true, trigger: { immediate: true } });
        expect(converted).not.toHaveProperty('conditions');
        expect(updateOldRules([converted])[0].when).toEqual(converted.when); // Once is enough
      }
    });

    test.each([
      [{ type: 'memory', value: 500 }], [{ type: 'age_and_domain', timeCriteria: { age: 60 } }], [{ type: 'inactive' }],
      [{ type: 'inactive', urlPatterns: ['reddit.com'] }], [{ type: 'url_pattern' }], [{ type: 'category' }], [{ type: 'domain' }],
      [{ gte: ['tab.memory', 5] }], [{ eq: ['tab.domain'] }], [{ foo: ['tab.domain', 'x'] }]
    ])('%j matches nothing, because something is missing', async old => {
      const [rule] = updateOldRules([{ id: 'r', enabled: true, conditions: old, then: [{ type: 'close' }] }]);
      expect(await getMatches(rule)).toEqual([]);
    });

    test('triggers', () => {
      const getTriggerOf = trigger => updateOldRules([{ id: 'r', enabled: true, when: { all: [isX] }, trigger }])[0];
      expect(getTriggerOf({ type: 'event' })).toMatchObject({ enabled: false, trigger: { type: 'immediate' } });
      expect(getTriggerOf({ type: 'periodic', interval: 45 })).toMatchObject({ enabled: false, trigger: { type: 'repeat', repeat_every: '45m' } });
      expect(getTriggerOf({ type: 'repeat', repeat_every: '45m' }).enabled).toBe(true);
    });

    test('also in rules that version 2 has stored, and leaves the others alone', () => {
      const template = { ...installed, when: { all: [isX, c('age', 'gt', '1h')] } };
      const none = { id: 'n', enabled: true, when: { none: [isX] } };
      const old = { id: 'o', enabled: true, when: { eq: ['tab.domain', 'x.com'] } };
      const updated = updateOldRules([template, none, old], 2);
      expect(updated[0]).toEqual({ ...template, flags });
      expect(updated[1]).toEqual({ ...none, flags });
      expect(updated[2]).toMatchObject({ enabled: false, when: isX });
    });
  });

  describe('writes into each rule what it has left alone so far', () => {
    const update = (rule, settings) => updateOldRules([{ id: 'r', enabled: true, when: { all: [isX] }, then: [{ type: 'close' }], ...rule }], 3, settings)[0];

    test('pinned tabs if they were protected in the settings', () => {
      expect(update({}, { skipPinned: true })).toEqual({
        id: 'r', enabled: true, when: { all: [isX] }, then: [{ type: 'close' }], flags: { skipPinned: true, keepGroups: true }
      });
      expect(update({}, { skipPinned: false }).flags).toEqual({ skipPinned: false, keepGroups: true });
    });

    test('what the rule itself said comes first, and other flags stay', () => {
      expect(update({ flags: { skipPinned: false, log: true } }, { skipPinned: true }).flags).toEqual({ skipPinned: false, keepGroups: true, log: true });
      expect(update({ flags: { skipPinned: true } }, { skipPinned: false }).flags.skipPinned).toBe(true);
    });

    test('suspending has never touched pinned tabs', () => {
      expect(update({ then: [{ type: 'suspend' }] }, { skipPinned: false }).flags.skipPinned).toBe(true);
      expect(update({ then: [{ action: 'discard' }] }, { skipPinned: false }).flags.skipPinned).toBe(true);
    });

    test('once: later changes of a rule stay', () => {
      const rule = { ...update({}), flags: { skipPinned: false, keepGroups: false } };
      expect(updateOldRules([rule], RULES_VERSION)).toEqual([rule]);
    });
  });
});

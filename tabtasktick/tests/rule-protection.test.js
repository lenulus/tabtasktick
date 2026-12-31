/**
 * What rules leave alone. The rule alone decides, with a flag for pinned tabs and one for groups. The
 * settings are only what new rules start with, so the engine must do the same whatever they say.
 */

import { runRules, previewRule } from '../lib/engine.v2.services.js';
import { getDefaultFlags, getReasonWithoutEffect, selectRulesToUpdate } from '../services/selection/ruleProtection.js';
import { describeProtection } from '../services/utils/ruleProtectionFormatter.js';
import { chromeMock, resetChromeMocks } from './utils/chrome-mock.js';
import { createTab } from './utils/tab-factory.js';

const PINNED = 1;
const NORMAL = 2;

const { i18n } = chrome;
let context;

beforeEach(() => {
  global.chrome = { ...chromeMock, i18n };
  resetChromeMocks();
  chromeMock.tabs.remove.mockResolvedValue(undefined);
  context = {
    windows: [{ id: 1 }],
    tabs: [
      createTab({ id: PINNED, url: 'https://example.com/a', pinned: true }),
      createTab({ id: NORMAL, url: 'https://example.com/b' })
    ]
  };
});

const example = { subject: 'domain', operator: 'eq', value: 'example.com' };
const isPinned = value => ({ subject: 'pinned', operator: 'is', value });
const createRule = overrides => ({
  id: 'r', name: 'Rule', enabled: true, when: { all: [example] }, then: [{ type: 'close' }], ...overrides
});
const PROTECTED = { flags: { skipPinned: true } };

const closedTabs = () => chromeMock.tabs.remove.mock.calls.flat(2);
const matchedTabs = async rule => {
  const results = await runRules([rule], context, { dryRun: true });
  return results.rules.flatMap(r => r.matches.map(m => m.id));
};

describe('pinned tabs', () => {
  test('stay open if the rule protects them', async () => {
    await runRules([createRule(PROTECTED)], context);
    expect(closedTabs()).toEqual([NORMAL]);
  });

  test.each([undefined, {}, { log: true }, { skipPinned: false }])('are closed like the others if it does not: flags %j', async flags => {
    await runRules([createRule({ flags })], context);
    expect(closedTabs()).toEqual([PINNED, NORMAL]);
  });

  test('the settings make no difference for a rule', async () => {
    for (const skipPinnedByDefault of [true, false]) {
      chromeMock.storage.local.get.mockResolvedValue({ settings: { skipPinnedByDefault } });
      expect(await matchedTabs(createRule())).toEqual([PINNED, NORMAL]);
      expect(await matchedTabs(createRule(PROTECTED))).toEqual([NORMAL]);
    }
    await runRules([createRule()], context, { skipPinned: true }); // An option of earlier versions
    expect(closedTabs()).toEqual([PINNED, NORMAL]);
  });

  test('the preview shows the tabs that the rule would act on', async () => {
    const preview = async rule => (await previewRule(rule, context)).matches.map(m => m.id);
    expect(await preview(createRule(PROTECTED))).toEqual([NORMAL]);
    expect(await preview(createRule())).toEqual([PINNED, NORMAL]);
  });

  test('are protected under every kind of condition', async () => {
    for (const when of [
      { any: [example, { subject: 'url', operator: 'contains', value: 'example' }] },
      { none: [{ subject: 'domain', operator: 'eq', value: 'github.com' }] },
      example,
      { all: [] }
    ]) {
      expect(await matchedTabs(createRule({ when, ...PROTECTED }))).toEqual([NORMAL]);
    }
  });

  test('a rule with a condition about them does what the condition says', async () => {
    const match = when => matchedTabs(createRule({ when, ...PROTECTED }));
    expect(await match({ all: [example, isPinned(true)] })).toEqual([PINNED]);
    expect(await match({ all: [example, isPinned(false)] })).toEqual([NORMAL]);
    expect(await match({ any: [{ all: [isPinned(true)] }, example] })).toEqual([PINNED, NORMAL]);
  });

  test('a rule that unpins tabs reaches them', async () => {
    expect(await matchedTabs(createRule({ then: [{ type: 'unpin' }], ...PROTECTED }))).toEqual([PINNED, NORMAL]);
  });
});

test('new rules start with the settings, and with protection if one is missing', () => {
  expect(getDefaultFlags({ skipPinnedByDefault: false, keepGroupsByDefault: true })).toEqual({ skipPinned: false, keepGroups: true });
  expect(getDefaultFlags({})).toEqual({ skipPinned: true, keepGroups: true });
});

test.each([
  ['skipPinned', {}, null],
  ['skipPinned', { when: { all: [example, { none: [isPinned(true)] }] } }, 'condition'],
  ['skipPinned', { then: [{ action: 'unpin' }, { action: 'close' }] }, 'unpins'],
  ['skipPinned', { then: [{ type: 'group' }] }, 'onlyGroups'],
  ['skipPinned', { then: [{ type: 'group' }, { type: 'mute' }] }, null],
  ['skipPinned', { then: [] }, null],
  ['keepGroups', {}, 'noGrouping'],
  ['keepGroups', { then: [{ type: 'group' }] }, null],
  ['keepGroups', { then: [{ type: 'group' }], when: { all: [{ subject: 'group_name', operator: 'eq', value: 'A' }] } }, 'condition']
])('knows whether %s makes a difference for %j', (flag, overrides, expected) => {
  expect(getReasonWithoutEffect(createRule(overrides), flag)).toBe(expected);
});

test('only rules that would do something else are offered for an update', () => {
  const rules = [
    createRule({ id: 'protecting', flags: { skipPinned: true, keepGroups: true } }),
    createRule({ id: 'not protecting', flags: { skipPinned: false, keepGroups: false } }),
    createRule({ id: 'without flags' }),
    createRule({ id: 'by condition', when: { all: [isPinned(true)] } }),
    createRule({ id: 'grouping', then: [{ type: 'group' }], flags: { skipPinned: false, keepGroups: false } })
  ];
  const select = (flag, value) => selectRulesToUpdate(rules, flag, value).map(rule => rule.id);
  expect(select('skipPinned', true)).toEqual(['not protecting', 'without flags']);
  expect(select('skipPinned', false)).toEqual(['protecting']);
  expect(select('keepGroups', true)).toEqual(['grouping']);
  expect(select('keepGroups', false)).toEqual([]);
});

test('the list of rules only names what makes a difference', () => {
  const flags = { skipPinned: true, keepGroups: true };
  expect(describeProtection(createRule({ flags }))).toBe('pinned tabs');
  expect(describeProtection(createRule({ flags, then: [{ type: 'group' }] }))).toBe('tab groups');
  expect(describeProtection(createRule({ flags, then: [{ type: 'group' }, { type: 'mute' }] }))).toBe('pinned tabs, tab groups');
  expect(describeProtection(createRule({ flags, when: { all: [isPinned(true)] } }))).toBe('');
  expect(describeProtection(createRule())).toBe('');
});

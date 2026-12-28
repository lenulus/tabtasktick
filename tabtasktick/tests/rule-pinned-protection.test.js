/**
 * "Protect Pinned Tabs": rules leave pinned tabs alone unless they are about pinned tabs.
 */

import { runRules, previewRule } from '../lib/engine.v2.services.js';
import { chromeMock, resetChromeMocks } from './utils/chrome-mock.js';
import { createTab } from './utils/tab-factory.js';

const PINNED = 1;
const NORMAL = 2;

let context;

beforeEach(() => {
  global.chrome = chromeMock;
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
const createRule = overrides => ({
  id: 'r', name: 'Rule', enabled: true, when: { all: [example] }, then: [{ type: 'close' }], ...overrides
});

const closedTabs = () => chromeMock.tabs.remove.mock.calls.flat(2);
const matchedTabs = async (rule, options) => {
  const results = await runRules([rule], context, { dryRun: true, ...options });
  return results.rules.flatMap(r => r.matches.map(m => m.id));
};

test('a rule does not close pinned tabs when they are protected', async () => {
  await runRules([createRule()], context, { skipPinned: true });
  expect(closedTabs()).toEqual([NORMAL]);
});

test('a rule closes pinned tabs when they are not protected', async () => {
  await runRules([createRule()], context, { skipPinned: false });
  expect(closedTabs()).toEqual([PINNED, NORMAL]);
});

test('the preview shows the tabs that the rule would act on', async () => {
  const preview = async skipPinned =>
    (await previewRule(createRule(), context, { skipPinned })).matches.map(m => m.id);

  expect(await preview(true)).toEqual([NORMAL]);
  expect(await preview(false)).toEqual([PINNED, NORMAL]);
});

test('protection covers every kind of group', async () => {
  for (const when of [
    { any: [example, { subject: 'url', operator: 'contains', value: 'example' }] },
    { none: [{ subject: 'domain', operator: 'eq', value: 'github.com' }] },
    example,
    { all: [] }
  ]) {
    expect(await matchedTabs(createRule({ when }), { skipPinned: true })).toEqual([NORMAL]);
  }
});

test('a rule about pinned tabs decides for itself', async () => {
  const pinned = value => ({ subject: 'pinned', operator: 'is', value });

  expect(await matchedTabs(createRule({ when: { all: [example, pinned(true)] } }), { skipPinned: true })).toEqual([PINNED]);
  expect(await matchedTabs(createRule({ when: { all: [example, pinned(false)] } }), { skipPinned: true })).toEqual([NORMAL]);
  expect(await matchedTabs(createRule({ when: { any: [{ all: [pinned(true)] }, example] } }), { skipPinned: true })).toEqual([PINNED, NORMAL]);
});

test('a rule that unpins tabs reaches pinned tabs', async () => {
  expect(await matchedTabs(createRule({ then: [{ type: 'unpin' }] }), { skipPinned: true })).toEqual([PINNED, NORMAL]);
});

test('the skipPinned flag of a rule overrides the setting', async () => {
  expect(await matchedTabs(createRule({ flags: { skipPinned: false } }), { skipPinned: true })).toEqual([PINNED, NORMAL]);
  expect(await matchedTabs(createRule({ flags: { skipPinned: true } }), { skipPinned: false })).toEqual([NORMAL]);
  expect(await matchedTabs(createRule({ flags: { log: true } }), { skipPinned: true })).toEqual([NORMAL]);
});

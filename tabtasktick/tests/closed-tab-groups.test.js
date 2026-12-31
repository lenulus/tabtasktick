/**
 * What the list of closed tabs looks like: which tabs are together, and which are one row.
 */

import { groupClosedTabs } from '../services/utils/closedTabGroups.js';

const NOON = new Date(2030, 0, 15, 12).getTime();
const HOUR = 60 * 60 * 1000;
let nextId = 1;

const close = (url, closedAt, type, more = {}) => ({
  id: `t${nextId++}`, url, closedAt, isWholeWindow: false, closedBy: { type, ...more }
});
const byRule = (url, closedAt, ruleId = 'r1') => close(url, closedAt, 'rule', { ruleId, ruleName: `Rule ${ruleId}` });

/** The addresses in each group, with the number of copies */
const outline = closedTabs => groupClosedTabs(closedTabs.sort((a, b) => b.closedAt - a.closedAt))
  .map(({ rows }) => rows.map(({ ids, tab }) => (ids.length > 1 ? `${tab.url} x${ids.length}` : tab.url)));

test('what the user closes in one go stays together, whatever is closed on the same day', () => {
  expect(outline([
    close('a', NOON, 'user'), close('b', NOON, 'user'),
    close('c', NOON - HOUR, 'user'), close('d', NOON - HOUR, 'user')
  ])).toEqual([['a', 'b'], ['c', 'd']]);
});

test('tabs that the user closes one by one share a group per day', () => {
  expect(outline([
    close('a', NOON, 'user'), close('b', NOON - HOUR, 'user'), close('c', NOON - 24 * HOUR, 'user')
  ])).toEqual([['a', 'b'], ['c']]);
});

test('a rule has one group per day, and every rule its own', () => {
  const groups = groupClosedTabs([byRule('a', NOON), byRule('b', NOON - HOUR), byRule('c', NOON - HOUR, 'r2'), byRule('d', NOON - 24 * HOUR)]);
  expect(groups.map(({ ruleName, closedAt, isOneTime, rows }) => [ruleName, closedAt, isOneTime, rows.length])).toEqual([
    ['Rule r1', NOON, false, 2],
    ['Rule r2', NOON - HOUR, true, 1],
    ['Rule r1', NOON - 24 * HOUR, true, 1]
  ]);
});

test('what a suggestion of the health report has closed is no group of the rule', () => {
  const groups = groupClosedTabs([
    close('a', NOON, 'report', { ruleName: 'Close old chats' }), close('b', NOON, 'report', { ruleName: 'Close old chats' }),
    close('c', NOON - HOUR, 'report', { ruleName: 'Close old chats' }), byRule('d', NOON - HOUR)
  ]);
  expect(groups.map(({ type, rows }) => [type, rows.length])).toEqual([['report', 2], ['report', 1], ['rule', 1]]);
});

test('copies that were closed in one go are one row, and later ones are another', () => {
  expect(outline([
    close('a', NOON, 'duplicates'), close('b', NOON, 'duplicates'), close('a', NOON, 'duplicates')
  ])).toEqual([['a x2', 'b']]);
  expect(outline([byRule('a', NOON), byRule('a', NOON - HOUR)])).toEqual([['a', 'a']]);
});

test('says whether a whole window was closed', () => {
  const [one, two] = [close('a', NOON, 'user'), close('b', NOON, 'user')].map(tab => ({ ...tab, isWholeWindow: true }));
  expect(groupClosedTabs([one, two])[0].isWindow).toBe(true);
  expect(groupClosedTabs([one, { ...two, isWholeWindow: false }])[0].isWindow).toBe(false);
});

test('nothing closed, no groups', () => {
  expect(groupClosedTabs([])).toEqual([]);
});

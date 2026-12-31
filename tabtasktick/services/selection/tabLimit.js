/**
 * @file tabLimit - Rules that only act while more than a certain number of tabs are open
 *
 * A rule can have a limit in addition to its conditions:
 *
 *     tabLimit: { count: 100, scope: 'all', onlyAsNeeded: true }
 *
 * - `count`: the rule acts while more tabs than this are open
 * - `scope`: 'all' counts the tabs of all windows together, 'window' counts and acts in each window
 *   on its own
 * - `onlyAsNeeded`: whether it stops as soon as the limit is met again, beginning with the tabs that
 *   have not been used for longest. Otherwise it acts on every tab that matches
 *
 * @module services/selection/tabLimit
 *
 * @architecture
 * - Layer: Selection Service (pure functions)
 * - Dependencies: action-validator (names of actions), lastUse
 * - Used By: rules engine, background (previews), rule editor
 */

import { getActionTypes } from '../../lib/action-validator.js';
import { getLastUse } from '../utils/lastUse.js';

const CLOSING_ACTIONS = ['close', 'close-duplicates', 'snooze'];

/**
 * What a rule does about the number of tabs. Suspended tabs stay open, but use no memory. A rule
 * that suspends therefore has a limit for the tabs that are not suspended. If it counted all of them,
 * it would never get back to the limit, and suspend more tabs each time.
 *
 * @param {Object} rule
 * @returns {'closes'|'suspends'|null} Null if the number stays the same, as for a rule that groups tabs
 */
export function getLimitEffect(rule) {
  const types = getActionTypes(rule);
  if (types.some(type => CLOSING_ACTIONS.includes(type))) return 'closes';
  return types.includes('suspend') ? 'suspends' : null;
}

/**
 * Compares the open tabs with the limit of a rule. A limit without a valid number is never exceeded.
 *
 * @param {Object} rule - Rule with a `tabLimit`
 * @param {chrome.tabs.Tab[]} openTabs - All open tabs, also those that the rule must leave alone
 * @returns {{ tabs: number, windows: number, windowsOver: number, tooMany: number, excess: Map<number|string, number> }}
 *   How many tabs count, how many windows are open, how many of these have more tabs than the limit,
 *   and by how many tabs the limit is exceeded: as a sum, and for each window (by ID) or under 'all'
 */
export function measureTabLimit(rule, openTabs) {
  const { count } = rule.tabLimit;
  const counted = getLimitEffect(rule) === 'suspends' ? openTabs.filter(tab => !tab.discarded) : openTabs;

  const countBy = getKey => counted.reduce((counts, tab) => counts.set(getKey(tab), (counts.get(getKey(tab)) ?? 0) + 1), new Map());
  const isOver = tabs => Number.isFinite(count) && tabs > count;
  const getExcess = counts => new Map([...counts].filter(([, tabs]) => isOver(tabs)).map(([key, tabs]) => [key, tabs - count]));

  const byWindow = countBy(tab => tab.windowId);
  const excess = getExcess(rule.tabLimit.scope === 'window' ? byWindow : countBy(() => 'all'));
  return {
    tabs: counted.length,
    windows: new Set(openTabs.map(tab => tab.windowId)).size,
    windowsOver: getExcess(byWindow).size,
    tooMany: [...excess.values()].reduce((sum, tabs) => sum + tabs, 0),
    excess
  };
}

/**
 * Selects the tabs on which a rule with a limit acts now.
 *
 * If it closes, snoozes or suspends tabs, it leaves those alone that are active or playing audio: they
 * count, but nobody wants to lose them because of a number. Whether it acts on pinned tabs is decided
 * by the rule, as without a limit (see ruleProtection.js).
 *
 * @param {Object} rule - Rule with a `tabLimit`
 * @param {Object[]} matches - The tabs that it matches, with the times from addTabTimes()
 * @param {Array<{tabId: number, action: string, success: boolean}>} plan - What its actions would do
 *   with all of them, from a dry run. Not every tab that matches would be changed: one of several
 *   duplicates stays open, for example
 * @param {chrome.tabs.Tab[]} openTabs - All open tabs
 * @returns {Object[]} The tabs to act on
 */
export function selectTabsOverLimit(rule, matches, plan, openTabs) {
  const { excess } = measureTabLimit(rule, openTabs);
  const getArea = tab => (rule.tabLimit.scope === 'window' ? tab.windowId : 'all');
  const overLimit = matches.filter(tab => excess.has(getArea(tab)));

  const effect = getLimitEffect(rule);
  if (!effect) return overLimit;

  const effective = effect === 'suspends' ? ['suspend'] : CLOSING_ACTIONS;
  const changed = new Set(plan.filter(step => step.success && effective.includes(step.action)).map(step => step.tabId));
  const candidates = overLimit.filter(tab => changed.has(tab.id) && !tab.active && !tab.audible);
  if (!rule.tabLimit.onlyAsNeeded) return candidates;

  const needed = new Map(excess);
  return candidates.sort((a, b) => getTime(a) - getTime(b)).filter(tab => {
    const area = getArea(tab);
    needed.set(area, needed.get(area) - 1);
    return needed.get(area) >= 0;
  });
}

/** Tabs are last if it is not known when they were used: they may be in use every day */
function getTime(tab) {
  return getLastUse(tab) ?? tab.createdAt ?? Number.MAX_SAFE_INTEGER;
}

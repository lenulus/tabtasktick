/**
 * @file ruleProtection - What a rule leaves alone although it matches: pinned tabs, and tabs in groups
 *
 * The rule alone decides, with a flag for each protection:
 *
 *     flags: { skipPinned: true, keepGroups: true }
 *
 * - `skipPinned`: it does nothing to pinned tabs
 * - `keepGroups`: if it groups tabs, it takes none out of the group that it is in, whatever the group
 *   is called and however the tab got there. That includes tabs that were opened from a link: Chrome
 *   adds them to the group of the page with the link
 *
 * Without a flag there is no protection. The same rule therefore always does the same, whatever the
 * settings are. The settings of the user are for the buttons, such as "Close Duplicates" and "Group
 * by Domain", and they are what new rules start with: their flags are stored with the rule. So the
 * rules engine must never read these settings.
 *
 * @module services/selection/ruleProtection
 *
 * @architecture
 * - Layer: Selection Service (pure functions)
 * - Dependencies: ruleConditions, action-validator (names of actions)
 * - Used By: selectTabs and the rules engine, background (new rules), rule editor and list, options page
 */

import { getActionTypes } from '../../lib/action-validator.js';
import { getRuleConditions, usesSubject } from './ruleConditions.js';

/** Each protection, as the flag of a rule and as the setting that new rules start with */
export const PROTECTIONS = [
  { flag: 'skipPinned', setting: 'skipPinnedByDefault' },
  { flag: 'keepGroups', setting: 'keepGroupsByDefault' }
];

/**
 * The flags that a new rule starts with
 *
 * @param {Object} settings - Settings of the user. One that is missing counts as on
 * @returns {{ skipPinned: boolean, keepGroups: boolean }}
 */
export function getDefaultFlags(settings) {
  return Object.fromEntries(PROTECTIONS.map(({ flag, setting }) => [flag, settings[setting] ?? true]));
}

/**
 * A new rule as it is stored: what it does not say about protections comes from the settings
 *
 * @param {Object} rule
 * @param {Object} settings - As for getDefaultFlags
 * @returns {Object} A copy of the rule, with `flags`
 */
export function withDefaultFlags(rule, settings) {
  return { ...rule, flags: { ...getDefaultFlags(settings), ...rule.flags } };
}

/**
 * Why a protection makes no difference for a rule
 *
 * @param {Object} rule - Rule, also of an older version
 * @param {string} flag - Flag from PROTECTIONS
 * @returns {'condition'|'unpins'|'onlyGroups'|'noGrouping'|null} Its conditions are about the same
 *   thing, or it unpins tabs: both mean that the rule acts on exactly what it says. Or it only groups
 *   tabs, and pinned ones cannot be in a group. Or it groups none. Null if the protection matters
 */
export function getReasonWithoutEffect(rule, flag) {
  const types = getActionTypes(rule);
  const asksAbout = subject => usesSubject(getRuleConditions(rule), subject);

  if (flag === 'keepGroups') {
    if (!types.includes('group')) return 'noGrouping';
    return asksAbout('group') || asksAbout('group_name') ? 'condition' : null;
  }
  if (asksAbout('pinned')) return 'condition';
  if (types.includes('unpin')) return 'unpins';
  return types.length > 0 && types.every(type => type === 'group') ? 'onlyGroups' : null;
}

/**
 * Whether a rule has to leave something alone
 *
 * @param {Object} rule
 * @param {string} flag - Flag from PROTECTIONS
 * @returns {boolean}
 */
export function isProtecting(rule, flag) {
  return Boolean(rule.flags?.[flag]) && !['condition', 'unpins'].includes(getReasonWithoutEffect(rule, flag));
}

/**
 * Selects the rules that would do something else if a flag had this value
 *
 * @param {Object[]} rules
 * @param {string} flag - Flag from PROTECTIONS
 * @param {boolean} value
 * @returns {Object[]}
 */
export function selectRulesToUpdate(rules, flag, value) {
  return rules.filter(rule => Boolean(rule.flags?.[flag]) !== value && getReasonWithoutEffect(rule, flag) === null);
}

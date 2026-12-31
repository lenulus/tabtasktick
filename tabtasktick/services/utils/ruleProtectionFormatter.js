/**
 * @file ruleProtectionFormatter - What rules leave alone, in the language of the user
 *
 * @module services/utils/ruleProtectionFormatter
 *
 * @architecture
 * - Layer: Utility (pure functions)
 * - Dependencies: i18n, ruleProtection
 * - Used By: dashboard (list of rules and rule editor)
 */

import { getReasonWithoutEffect } from '../selection/ruleProtection.js';
import { t } from './i18n.js';

/**
 * Lists what a rule leaves alone, such as "pinned tabs, tab groups"
 *
 * @param {Object} rule
 * @returns {string} Empty if there is nothing, or if it makes no difference for this rule
 */
export function describeProtection(rule) {
  const names = { skipPinned: t('dashboard_rules_protect_cardPinned'), keepGroups: t('dashboard_rules_protect_cardGroups') };
  return Object.keys(names)
    .filter(flag => rule.flags?.[flag] && getReasonWithoutEffect(rule, flag) === null)
    .map(flag => names[flag])
    .join(', ');
}

/**
 * Explains a protection next to its option: what it means, or why it makes no difference for a rule
 *
 * @param {Object} rule
 * @param {'skipPinned'|'keepGroups'} flag
 * @returns {string}
 */
export function explainProtection(rule, flag) {
  const reason = getReasonWithoutEffect(rule, flag);
  if (flag === 'keepGroups') {
    return t(reason === 'condition' ? 'dashboard_rules_protect_groupsCondition' : 'dashboard_rules_protect_groupsHelp');
  }
  return {
    condition: t('dashboard_rules_protect_pinnedCondition'),
    unpins: t('dashboard_rules_protect_pinnedUnpins'),
    onlyGroups: t('dashboard_rules_protect_pinnedOnlyGroups')
  }[reason] ?? t('dashboard_rules_protect_pinnedHelp');
}

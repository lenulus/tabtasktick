/**
 * @file tabLimitFormatter - Tab limits of rules in the language of the user
 *
 * @module services/utils/tabLimitFormatter
 *
 * @architecture
 * - Layer: Utility (pure functions)
 * - Dependencies: i18n, tabLimit, ruleProtection, action-validator
 * - Used By: dashboard (list of rules and rule editor)
 */

import { isProtecting } from '../selection/ruleProtection.js';
import { getLimitEffect } from '../selection/tabLimit.js';
import { closesTabs, getActionTypes } from '../../lib/action-validator.js';
import { t, tPlural } from './i18n.js';

/**
 * Describes the limit of a rule, such as "more than 100 tabs in all windows together · as many as needed"
 *
 * @param {Object} rule - Rule with a `tabLimit`
 * @returns {string}
 */
export function describeTabLimit(rule) {
  const { count, scope, onlyAsNeeded } = rule.tabLimit;
  const limit = tPlural(scope === 'window' ? 'dashboard_rules_limit_cardWindow' : 'dashboard_rules_limit_cardAll', count);
  if (!getLimitEffect(rule)) return limit;
  return `${limit} · ${t(onlyAsNeeded ? 'dashboard_rules_limit_cardNeeded' : 'dashboard_rules_limit_cardEvery')}`;
}

/**
 * Describes which tabs count for the limit of a rule, and which ones it leaves alone
 *
 * @param {Object} rule
 * @returns {string}
 */
export function describeCountedTabs(rule) {
  const effect = getLimitEffect(rule);
  const counted = t(effect === 'suspends' ? 'dashboard_rules_limit_noteLoaded' : 'dashboard_rules_limit_noteOpen');
  if (!effect) return counted;
  return `${counted} ${t(isProtecting(rule, 'skipPinned') ? 'dashboard_rules_limit_noteSafe' : 'dashboard_rules_limit_noteInUse')}`;
}

/**
 * Describes what a rule with a limit would do now, such as "You have 143 tabs open. This rule would
 * close 43 tabs now."
 *
 * @param {Object} rule - Rule with a `tabLimit`
 * @param {Object} preview - Answer to the message `previewRule`
 * @returns {string} Only how many tabs there are, if the rule has no action yet
 */
export function describeLimitResult(rule, { tabLimit, affectedCount }) {
  const effect = getLimitEffect(rule);
  const sentences = [];

  if (rule.tabLimit.scope === 'window') {
    sentences.push(tPlural('dashboard_rules_limit_windows', tabLimit.windowsOver, [tabLimit.windows]));
  } else {
    sentences.push(tPlural(effect === 'suspends' ? 'dashboard_rules_limit_loaded' : 'dashboard_rules_limit_open', tabLimit.tabs));
  }

  if (getActionTypes(rule).length > 0) {
    sentences.push(affectedCount > 0 ? tPlural(getResultKey(rule), affectedCount) : t('dashboard_rules_limit_nothing'));
    if (effect && rule.tabLimit.onlyAsNeeded && affectedCount < tabLimit.tooMany) {
      sentences.push(t('dashboard_rules_limit_tooFew'));
    }
  }
  return sentences.join(' ');
}

function getResultKey(rule) {
  if (closesTabs(rule)) return 'dashboard_rules_limit_wouldClose';

  const [type, ...others] = getActionTypes(rule);
  if (type === 'snooze') return 'dashboard_rules_limit_wouldSnooze';
  return type === 'suspend' && others.length === 0 ? 'dashboard_rules_limit_wouldSuspend' : 'dashboard_rules_limit_wouldChange';
}

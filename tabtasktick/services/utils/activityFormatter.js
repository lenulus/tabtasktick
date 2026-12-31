// services/utils/activityFormatter.js
// Locale-aware formatting of activity messages from rule execution results.
// Output depends only on the active locale (via the i18n helper).

import { t, tPlural } from './i18n.js';

const TRIGGER_KEYS = {
  manual: 'activity_trigger_manual',
  immediate: 'activity_trigger_immediate',
  repeat: 'activity_trigger_repeat',
  once: 'activity_trigger_once'
};

/**
 * Format activity message from rule execution results
 * @param {string} ruleName - Name of the rule
 * @param {object} results - Execution results from engine
 * @param {'manual'|'immediate'|'repeat'|'once'} triggerType - Why the rule has run
 * @returns {string} Formatted activity message
 */
export function formatRuleActivityMessage(ruleName, results, triggerType) {
  const trigger = t(TRIGGER_KEYS[triggerType]);
  if (!results || !results.rules || results.rules.length === 0) {
    return t('activity_noActions', [ruleName, trigger]);
  }

  const ruleResult = results.rules[0];
  const actions = ruleResult.actions || [];

  // Count actions by type
  const actionCounts = {};
  for (const action of actions) {
    if (action.success) {
      const type = action.action || action.type;
      actionCounts[type] = (actionCounts[type] || 0) + 1;
    }
  }

  // Build detailed message
  const actionParts = [];
  for (const [type, count] of Object.entries(actionCounts)) {
    actionParts.push(formatActionCount(type, count));
  }

  if (actionParts.length === 0) {
    return t('activity_noSuccess', [ruleName, trigger]);
  }

  return t('activity_summary', [ruleName, actionParts.join(t('activity_join')), trigger]);
}

/**
 * What the lists of recent activity say about an entry
 * @param {{action: string, details: string}} activity - As it is stored
 * @returns {string} Starts with a capital letter, except for the name of a rule: it stays as the user wrote it
 */
export function getActivityText({ action, details }) {
  return action === 'rule' ? details : details.charAt(0).toLocaleUpperCase() + details.slice(1);
}

function formatActionCount(type, count) {
  if (type === 'close-duplicates') return tPlural('activity_closedDuplicates', count);
  return tPlural('activity_actionPart', count, [formatActionType(type)]);
}

/**
 * Format action type for display with proper grammar
 * @param {string} type - Action type
 * @returns {string} Formatted action description
 */
function formatActionType(type) {
  const verbKeys = {
    'close': 'activity_verb_close',
    'reopen': 'activity_verb_reopen',
    'group': 'activity_verb_group',
    'snooze': 'activity_verb_snooze',
    'bookmark': 'activity_verb_bookmark',
    'pin': 'activity_verb_pin',
    'unpin': 'activity_verb_unpin',
    'mute': 'activity_verb_mute',
    'unmute': 'activity_verb_unmute',
    'discard': 'activity_verb_discard',
    'suspend': 'activity_verb_discard',
    'move': 'activity_verb_move',
    'move_to_window': 'activity_verb_move'
  };

  return verbKeys[type] ? t(verbKeys[type]) : type;
}

/**
 * Get pluralized action noun
 * @param {number} count - Number of actions
 * @returns {string} "action" or "actions"
 */
export function pluralizeAction(count) {
  return tPlural('activity_actionNoun', count);
}

/**
 * Format action counts for UI display
 * @param {object} actionCounts - Object mapping action types to counts
 * @returns {string} Formatted action summary (e.g., "closed 2 tabs, grouped 5 tabs")
 */
export function formatActionCounts(actionCounts) {
  if (!actionCounts || Object.keys(actionCounts).length === 0) {
    return t('activity_noMatching');
  }

  const actionParts = [];
  for (const [type, count] of Object.entries(actionCounts)) {
    actionParts.push(formatActionCount(type, count));
  }

  return actionParts.join(t('activity_join'));
}

/**
 * Says that "Group by Domain" found nothing to do, and why, if tabs were left in their groups
 * @param {string} message - What the page says in this case
 * @param {number} keptInGroups - From the answer to the message `groupByDomain`
 * @returns {string}
 */
export function formatNothingToGroup(message, keptInGroups) {
  return keptInGroups > 0 ? `${message}. ${tPlural('group_keptInGroups', keptInGroups)}` : message;
}

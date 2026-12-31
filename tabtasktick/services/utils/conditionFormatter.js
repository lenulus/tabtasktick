/**
 * @file conditionFormatter - Rule conditions in words
 *
 * @description
 * The names of condition subjects, operators and categories in the language of the user, and
 * conditions as a sentence. The rule editor and the list of rules both use them, so they call
 * everything the same.
 *
 * @module services/utils/conditionFormatter
 *
 * @architecture
 * - Layer: Utility Service (pure functions, output depends only on the language)
 * - Dependencies: i18n, ruleConditions, lib/utils/time.js
 * - Used By: lib/conditions-builder.js, dashboard/modules/views/rules.js
 */

import { splitDuration } from '../../lib/utils/time.js';
import { CONDITION_SUBJECTS, isGroup } from '../selection/ruleConditions.js';
import { t } from './i18n.js';

/** @returns {string} The name of a condition subject. One that is not known stays as it is */
export function getSubjectLabel(subject) {
  const labels = {
    url: t('dashboard_rules_subject_url'),
    title: t('dashboard_rules_subject_title'),
    domain: t('dashboard_rules_subject_domain'),
    domainCount: t('dashboard_rules_subject_domainCount'),
    origin: t('dashboard_rules_subject_origin'),
    age: t('dashboard_rules_subject_age'),
    last_access: t('dashboard_rules_subject_lastAccess'),
    pinned: t('dashboard_rules_subject_pinned'),
    last_sound: t('dashboard_rules_subject_lastSound'),
    time_playing: t('dashboard_rules_subject_timePlaying'),
    audible: t('dashboard_rules_subject_audible'),
    muted: t('dashboard_rules_subject_muted'),
    group: t('dashboard_rules_subject_group'),
    group_name: t('dashboard_rules_subject_groupName'),
    window_id: t('dashboard_rules_subject_windowId'),
    duplicate: t('dashboard_rules_subject_duplicate'),
    category: t('dashboard_rules_subject_category'),
    meeting: t('dashboard_rules_subject_meeting'),
    index: t('dashboard_rules_subject_index'),
    active: t('dashboard_rules_subject_active')
  };
  return Object.hasOwn(labels, subject) ? labels[subject] : String(subject);
}

/** @returns {string} What there is to know about a condition subject that its name does not say, or '' */
export function getSubjectHint(subject) {
  const hints = {
    last_sound: t('dashboard_rules_hint_lastSound'),
    time_playing: t('dashboard_rules_hint_timePlaying')
  };
  return hints[subject] ?? '';
}

/** Whether a subject says how long ago something was. Other durations say how long something is or took */
export const isTimeAgo = subject => subject === 'last_access' || subject === 'last_sound';

/**
 * @param {string} operator - Main name of an operator, such as 'gt'
 * @param {string} [subject] - Subject of the condition: "greater than" is "more than … ago" for the last use
 * @returns {string} The name of an operator. One that is not known stays as it is
 */
export function getOperatorLabel(operator, subject) {
  const type = CONDITION_SUBJECTS[subject]?.type;
  const labels = {
    eq: t('dashboard_rules_op_eq'),
    neq: t('dashboard_rules_op_neq'),
    gt: t('dashboard_rules_op_gt'),
    gte: t('dashboard_rules_op_gte'),
    lt: t('dashboard_rules_op_lt'),
    lte: t('dashboard_rules_op_lte'),
    contains: t('dashboard_rules_op_contains'),
    notContains: t('dashboard_rules_op_notContains'),
    startsWith: t('dashboard_rules_op_startsWith'),
    endsWith: t('dashboard_rules_op_endsWith'),
    regex: t('dashboard_rules_op_regex'),
    in: t('dashboard_rules_op_in'),
    nin: t('dashboard_rules_op_nin'),
    is: t('dashboard_rules_op_is'),
    isNot: t('dashboard_rules_op_isNot')
  };
  if (isTimeAgo(subject)) {
    Object.assign(labels, {
      gt: t('dashboard_rules_op_moreThanAgo'),
      gte: t('dashboard_rules_op_atLeastAgo'),
      lt: t('dashboard_rules_op_lessThanAgo'),
      lte: t('dashboard_rules_op_atMostAgo')
    });
  } else if (type === 'duration') {
    Object.assign(labels, { gt: t('dashboard_rules_op_moreThan'), lt: t('dashboard_rules_op_lessThan') });
  } else if (type === 'origin' || type === 'meeting') {
    Object.assign(labels, { eq: labels.is, neq: labels.isNot });
  }
  return Object.hasOwn(labels, operator) ? labels[operator] : String(operator);
}

/** @returns {string} "ALL", "ANY" or "NONE" */
export function getJunctionLabel(junction) {
  switch (junction) {
  case 'any': return t('dashboard_rules_junctionAny');
  case 'none': return t('dashboard_rules_junctionNone');
  default: return t('dashboard_rules_junctionAll');
  }
}

/** @returns {string} The name of a category of websites. One that is not known stays as it is */
export function getCategoryLabel(category) {
  const labels = {
    social: t('dashboard_rules_category_social'),
    video: t('dashboard_rules_category_video'),
    news: t('dashboard_rules_category_news'),
    shopping: t('dashboard_rules_category_shopping'),
    productivity: t('dashboard_rules_category_productivity'),
    ai: t('dashboard_rules_category_ai'),
    reference: t('dashboard_rules_category_reference'),
    dev: t('dashboard_rules_category_dev'),
    gaming: t('dashboard_rules_category_gaming'),
    finance: t('dashboard_rules_category_finance'),
    communication: t('dashboard_rules_category_communication'),
    entertainment: t('dashboard_rules_category_entertainment'),
    education: t('dashboard_rules_category_education'),
    travel: t('dashboard_rules_category_travel'),
    food_delivery: t('dashboard_rules_category_food_delivery'),
    health_fitness: t('dashboard_rules_category_health_fitness'),
    government: t('dashboard_rules_category_government'),
    adult: t('dashboard_rules_category_adult'),
    crypto: t('dashboard_rules_category_crypto'),
    sports: t('dashboard_rules_category_sports'),
    music: t('dashboard_rules_category_music'),
    search: t('dashboard_rules_category_search'),
    test: t('dashboard_rules_category_test')
  };
  return Object.hasOwn(labels, category) ? labels[category] : String(category);
}

/** @returns {Array<{value: string, label: string}>} The ways in which a tab can be opened */
export function getOrigins() {
  return [
    { value: 'user', label: t('dashboard_rules_origin_user') },
    { value: 'link', label: t('dashboard_rules_origin_link') },
    { value: 'redirect', label: t('dashboard_rules_origin_redirect') },
    { value: 'typed', label: t('dashboard_rules_origin_typed') },
    { value: 'bookmark', label: t('dashboard_rules_origin_bookmark') }
  ];
}

/** @returns {Array<{value: string, label: string}>} The kinds of meeting pages (see meetingPages.js) */
export function getMeetingPageKinds() {
  return [
    { value: 'app', label: t('dashboard_rules_meeting_app') },
    { value: 'browser', label: t('dashboard_rules_meeting_browser') }
  ];
}

/**
 * Describes conditions in words, such as "ALL of: URL contains x, Pinned is no".
 *
 * @param {Object} conditions - A condition or a group in the form that `simplifyConditions` returns
 * @returns {string}
 */
export function describeConditions(conditions) {
  if (!isGroup(conditions)) return describeCondition(conditions);

  const junction = ['all', 'any', 'none'].find(name => name in conditions);
  const items = [conditions[junction] ?? []].flat();
  if (items.length === 0) return t('dashboard_rules_condNoConditions');

  const descriptions = items.map(item => (isGroup(item) ? `(${describeConditions(item)})` : describeCondition(item)));
  return t('dashboard_rules_condJunctionOf', [getJunctionLabel(junction), descriptions.join(', ')]);
}

/** Describes a single condition, such as "URL contains x" */
export function describeCondition(condition) {
  if (typeof condition?.subject !== 'string') return t('dashboard_rules_condUnknown');

  const { subject, operator, value, not } = condition;
  const type = CONDITION_SUBJECTS[subject]?.type;
  const parts = [getSubjectLabel(subject), getOperatorLabel(operator, subject), describeValue(value, type)];
  const description = isTimeAgo(subject) ? t('dashboard_rules_condAgo', parts) : t('dashboard_rules_condTriple', parts);
  return not ? t('dashboard_rules_condNot', description) : description;
}

function describeValue(value, type) {
  if (value === true) return t('dashboard_rules_valueYes');
  if (value === false) return t('dashboard_rules_valueNo');
  if (type === 'category') return [value ?? []].flat().map(getCategoryLabel).join(', ');
  if (type === 'origin') return findLabel(getOrigins(), value);
  if (type === 'meeting') return findLabel(getMeetingPageKinds(), value);
  if (type === 'duration' && typeof value === 'number') {
    const duration = splitDuration(value);
    if (duration) return `${duration.value}${duration.unit}`;
  }
  return String(value ?? '');
}

const findLabel = (choices, value) => choices.find(choice => choice.value === value)?.label ?? String(value ?? '');

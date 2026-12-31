/**
 * @file ruleConditions - What a rule condition means
 *
 * @description
 * The single definition of the condition subjects and operators. The rules engine uses it to
 * decide which tabs match, and the rule editor uses it to decide which conditions can be saved,
 * so the editor cannot offer something that the engine reads differently.
 *
 * Every condition has three possible answers: yes, no and UNKNOWN. The answer is UNKNOWN when
 * the condition is incomplete (a blank value, an invalid regex) or when the tab has no such
 * value (a page that has not loaded yet has no URL, an ungrouped tab has no group name).
 * The opposite of UNKNOWN is still UNKNOWN, and only "yes" is a match. That way a condition that
 * cannot be checked never matches, whether it stands on its own, under NOT or in a NONE group.
 * Rules close tabs, so the safe answer to "don't know" is to leave the tab alone.
 *
 * @module services/selection/ruleConditions
 *
 * @architecture
 * - Layer: Selection Service (pure functions, no Chrome API calls)
 * - Dependencies: lib/utils/time.js, lib/domain-categories.js, meetingPages
 * - Used By: selectTabs.js (rules engine), lib/conditions-builder.js (rule editor)
 */

import { parseDuration } from '../../lib/utils/time.js';
import { countsAsMainCategory } from '../../lib/domain-categories.js';
import { getMeetingPage } from '../utils/meetingPages.js';

const UNKNOWN = null;

/** Reads a value that comes from the page. A tab has none until its URL is known. */
const fromPage = read => (tab, context) => (tab.url ? read(tab, context) : undefined);

/**
 * Condition subjects: the type of value each one has, and how to read it from a tab.
 * `read` returns undefined if the tab has no such value.
 */
export const CONDITION_SUBJECTS = {
  url: { type: 'string', read: fromPage(tab => tab.url) },
  title: { type: 'string', read: fromPage(tab => tab.title) },
  domain: { type: 'string', read: fromPage(tab => tab.domain) },
  domainCount: { type: 'number', read: fromPage((tab, context) => context.domainCounts.get(tab.domain)) },
  // Chrome does not tell extensions how a tab was opened, so real tabs have no origin
  origin: { type: 'origin', read: tab => tab.origin },
  age: { type: 'duration', read: tab => tab.age },
  last_access: { type: 'duration', read: tab => tab.last_access },
  pinned: { type: 'boolean', read: tab => Boolean(tab.pinned) },
  // How long the tab has been silent. A call that is going on is silent for seconds, not for hours
  last_sound: { type: 'duration', read: tab => tab.last_sound },
  // How long it has played on its website, without short sounds such as those of new messages
  time_playing: { type: 'duration', read: tab => tab.playedFor },
  audible: { type: 'boolean', read: tab => Boolean(tab.audible) },
  muted: { type: 'boolean', read: tab => Boolean(tab.mutedInfo?.muted) },
  group: { type: 'boolean', read: tab => isGrouped(tab) },
  group_name: { type: 'string', read: (tab, context) => (isGrouped(tab) ? context.groupTitles?.get(tab.groupId) : undefined) },
  window_id: { type: 'number', read: tab => tab.windowId },
  duplicate: { type: 'boolean', read: (tab, context) => (tab.dupeKey ? context.duplicates.has(tab.id) : undefined) },
  category: { type: 'category', read: fromPage(tab => tab.category) },
  meeting: { type: 'meeting', read: fromPage(tab => getMeetingPage(tab.url) ?? 'none') },
  index: { type: 'number', read: tab => tab.index },
  active: { type: 'boolean', read: tab => Boolean(tab.active) }
};

/** Other names for the same subjects, used by built-in rules and rules written as JSON */
const SUBJECT_ALIASES = {
  isPinned: 'pinned',
  isAudible: 'audible',
  isMuted: 'muted',
  isActive: 'active',
  isDupe: 'duplicate',
  grouped: 'group',
  windowId: 'window_id'
};

const OPERATOR_ALIASES = {
  '=': 'eq', '==': 'eq', equals: 'eq',
  '!=': 'neq', not_equals: 'neq', notEquals: 'neq',
  '>': 'gt', greater_than: 'gt', greaterThan: 'gt',
  '>=': 'gte', greater_than_or_equal: 'gte', greaterThanOrEqual: 'gte',
  '<': 'lt', less_than: 'lt', lessThan: 'lt',
  '<=': 'lte', less_than_or_equal: 'lte', lessThanOrEqual: 'lte',
  not_contains: 'notContains',
  starts_with: 'startsWith',
  ends_with: 'endsWith',
  matches: 'regex',
  not_in: 'nin', notIn: 'nin',
  is_not: 'isNot'
};

const lower = value => String(value).toLowerCase();

const OPERATORS = {
  eq: (actual, expected) => actual === expected,
  neq: (actual, expected) => actual !== expected,
  gt: (actual, expected) => actual > expected,
  gte: (actual, expected) => actual >= expected,
  lt: (actual, expected) => actual < expected,
  lte: (actual, expected) => actual <= expected,
  contains: (actual, expected) => lower(actual).includes(lower(expected)),
  notContains: (actual, expected) => !lower(actual).includes(lower(expected)),
  startsWith: (actual, expected) => lower(actual).startsWith(lower(expected)),
  endsWith: (actual, expected) => lower(actual).endsWith(lower(expected)),
  regex: (actual, expected) => new RegExp(expected, 'i').test(String(actual)),
  in: (actual, expected) => expected.includes(actual),
  nin: (actual, expected) => !expected.includes(actual),
  is: (actual, expected) => Boolean(actual) === expected,
  isNot: (actual, expected) => Boolean(actual) !== expected
};

const NUMERIC_OPERATORS = ['gt', 'gte', 'lt', 'lte'];
const TEXT_OPERATORS = ['contains', 'notContains', 'startsWith', 'endsWith', 'regex'];
const LIST_OPERATORS = ['in', 'nin'];
const BOOLEAN_OPERATORS = ['is', 'isNot'];

const GROUPS = ['all', 'any', 'none'];

/** Whether a tab is in a group */
export function isGrouped(tab) {
  return Boolean(tab.groupId) && tab.groupId !== -1;
}

function getSubjectName(subject) {
  return SUBJECT_ALIASES[subject] || subject;
}

function getOperatorName(operator) {
  return OPERATOR_ALIASES[operator] || operator;
}

/**
 * Whether tabs match a set of conditions.
 *
 * @param {Object} tab - Tab with the derived fields that selectTabs adds (domain, age, dupeKey, ...)
 * @param {Object|Array} conditions - A condition, a group (`all`, `any`, `none`) or a list (all of them)
 * @param {Object} context - duplicates (Set of tab IDs), domainCounts (Map), windows (Array) and,
 *   if a condition uses group names, groupTitles (Map of group ID to title)
 * @returns {boolean} True only if the answer is a certain "yes"
 */
export function matchesConditions(tab, conditions, context) {
  return evaluate(tab, conditions, context) === true;
}

/**
 * The conditions of a rule: `when`, or `conditions` in older rules
 *
 * @param {Object} rule
 * @returns {Object|Array|undefined} Conditions as for matchesConditions
 */
export function getRuleConditions(rule) {
  if (rule.when) return rule.when;

  // In older rules an empty object means every tab
  const isEmptyObject = rule.conditions && Object.keys(rule.conditions).length === 0;
  return isEmptyObject ? { all: [] } : rule.conditions;
}

/**
 * Whether any condition uses a subject.
 *
 * @param {Object|Array} conditions - Conditions as for matchesConditions
 * @param {string} subject - Subject name from CONDITION_SUBJECTS
 * @returns {boolean}
 */
export function usesSubject(conditions, subject) {
  if (!conditions || typeof conditions !== 'object') return false;
  if (Array.isArray(conditions)) return conditions.some(item => usesSubject(item, subject));
  return getSubjectName(conditions.subject) === subject ||
    GROUPS.some(group => usesSubject(conditions[group], subject));
}

/**
 * Finds out why a single condition can never be checked.
 *
 * @param {Object} condition - `{ subject, operator, value }`
 * @returns {string|null} 'subject', 'operator', 'value' (blank or of the wrong kind) or 'regex'
 *   (not a valid regular expression), or null if the condition is complete
 */
export function findConditionProblem(condition) {
  const { subject, operator, value } = condition || {};
  if (!subject || typeof subject !== 'string') return 'subject';

  const operatorName = getOperatorName(operator);
  if (!Object.hasOwn(OPERATORS, operatorName)) return 'operator';

  const type = CONDITION_SUBJECTS[getSubjectName(subject)]?.type;
  const expected = readExpectedValue(getSubjectName(subject), type, operatorName, value);
  if (expected === undefined) return 'value';

  if (operatorName === 'regex') {
    try {
      new RegExp(expected, 'i');
    } catch {
      return 'regex';
    }
  }
  return null;
}

/**
 * Rewrites conditions in the form of the rule editor, without changing what they mean: subjects and
 * operators under their main names, and groups with a single junction and without `not`.
 *
 * @param {Object|Array} node - Conditions as for matchesConditions
 * @returns {Object} The same conditions. What is not a condition stays as it is
 */
export function simplifyConditions(node) {
  if (Array.isArray(node)) return { all: node.map(simplifyConditions) };
  if (!node || typeof node !== 'object') return node;
  if (!isGroup(node)) return simplifyCondition(node);

  const groups = GROUPS.filter(group => group in node).map(group => (Array.isArray(node[group])
    ? { [group]: node[group].map(simplifyConditions) }
    : { none: [] })); // Never matches, like a group that cannot be read
  const simplified = groups.length === 1 ? groups[0] : { all: groups };
  return node.not === true ? { none: [simplified] } : simplified;
}

/** Whether this is a group of conditions, and not a single one */
export function isGroup(node) {
  return Boolean(node) && typeof node === 'object' && GROUPS.some(group => group in node);
}

function simplifyCondition(condition) {
  if (typeof condition.subject !== 'string') return condition;

  const simplified = {
    ...condition,
    subject: getSubjectName(condition.subject),
    operator: getOperatorName(condition.operator)
  };
  const expected = readBoolean(condition.value);
  if (CONDITION_SUBJECTS[simplified.subject]?.type !== 'boolean' || expected === undefined) return simplified;

  if (['is', 'eq'].includes(simplified.operator)) return { ...simplified, operator: 'is', value: expected };
  if (['isNot', 'neq'].includes(simplified.operator)) return { ...simplified, operator: 'is', value: !expected };
  return simplified;
}

/** Answers a condition or a group for one tab: true, false or UNKNOWN */
function evaluate(tab, node, context) {
  if (!node || typeof node !== 'object') return UNKNOWN;
  if (Array.isArray(node)) return every(node.map(item => evaluate(tab, item, context)));

  const groups = GROUPS.filter(group => group in node);
  const answer = groups.length > 0
    ? every(groups.map(group => evaluateGroup(tab, group, node[group], context)))
    : evaluateCondition(tab, node, context);

  return node.not === true ? opposite(answer) : answer;
}

function evaluateGroup(tab, group, items, context) {
  if (!Array.isArray(items)) return UNKNOWN;
  const answers = items.map(item => evaluate(tab, item, context));

  if (group === 'all') return every(answers); // An empty "all" group means every tab
  if (group === 'any') return some(answers);
  return items.length > 0 ? opposite(some(answers)) : UNKNOWN;
}

function every(answers) {
  if (answers.includes(false)) return false;
  return answers.includes(UNKNOWN) ? UNKNOWN : true;
}

function some(answers) {
  if (answers.includes(true)) return true;
  return answers.includes(UNKNOWN) ? UNKNOWN : false;
}

function opposite(answer) {
  return answer === UNKNOWN ? UNKNOWN : !answer;
}

function evaluateCondition(tab, condition, context) {
  if (findConditionProblem(condition)) return UNKNOWN;

  const subject = getSubjectName(condition.subject);
  const actual = readActualValue(tab, subject, context);
  if (actual === undefined || actual === null) return UNKNOWN;

  const operator = getOperatorName(condition.operator);
  const type = CONDITION_SUBJECTS[subject]?.type || typeof actual;
  const expected = readExpectedValue(subject, type, operator, condition.value);
  if (expected === undefined) return UNKNOWN;

  // The first category of a site decides, and umbrella categories count as well. If only one of its
  // other categories is listed, the site neither clearly belongs to the list nor clearly does not.
  if (subject === 'category' && LIST_OPERATORS.includes(operator) && !expected.includes(actual)) {
    const listed = (tab.categories || []).filter(category => expected.includes(category));
    if (listed.some(category => countsAsMainCategory(tab.domain ?? '', category))) return operator === 'in';
    if (listed.length > 0) return UNKNOWN;
  }
  return OPERATORS[operator](actual, expected);
}

/** Reads the subject of a condition from the tab, or `window.<property>` from its window */
function readActualValue(tab, subject, context) {
  if (Object.hasOwn(CONDITION_SUBJECTS, subject)) return CONDITION_SUBJECTS[subject].read(tab, context);

  if (subject.startsWith('window.')) {
    const window = context.windows?.find(w => w.id === tab.windowId);
    return window?.[subject.slice('window.'.length)];
  }
  return tab[subject]; // Any other property of a Chrome tab, such as `id` or `status`
}

/**
 * Turns the value of a condition into what the operator compares with.
 * Returns undefined if it is blank or cannot be compared with this subject.
 */
function readExpectedValue(subject, type, operator, value) {
  if (LIST_OPERATORS.includes(operator)) {
    const list = (Array.isArray(value) ? value : [value]).filter(item => !isBlank(item));
    return list.length > 0 ? list : undefined;
  }
  if (isBlank(value)) return undefined;

  if (BOOLEAN_OPERATORS.includes(operator) || type === 'boolean') return readBoolean(value);
  if (TEXT_OPERATORS.includes(operator)) return readText(subject, operator, value);
  if (NUMERIC_OPERATORS.includes(operator) || type === 'number' || type === 'duration') return readNumber(type, value);
  return readText(subject, operator, value);
}

function isBlank(value) {
  return value === undefined || value === null || String(value).trim() === '';
}

function readBoolean(value) {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return undefined;
}

function readNumber(type, value) {
  const isDuration = type === 'duration' && /^[\d.]+[smhd]$/.test(value);
  const number = isDuration ? parseDuration(value) || NaN : Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function readText(subject, operator, value) {
  const text = String(value);
  if (subject !== 'domain' || operator === 'regex') return text;

  return toDomain(text) || undefined;
}

/** The domain of a tab is lowercase and has no "www.", so "www.GitHub.com" means github.com */
export function toDomain(value) {
  return String(value).trim().toLowerCase().replace(/^www\./, '');
}

/**
 * @file RuleResultsService - Remembers for a week how many tabs each rule has closed, grouped and so on
 *
 * @description
 * For "What your rules did this week" on the overview. Only numbers are stored, one per rule, day and
 * action. Days are those of the user's calendar.
 *
 * @module services/execution/RuleResultsService
 *
 * @architecture
 * - Layer: Execution Service
 * - Dependencies: serialQueue, chrome.storage.local
 * - Used By: background (when a rule has run, health report)
 * - Storage: `ruleResults` as { '2030-05-17': { [ruleId]: { name, counts: { close: 3 } } } }. Nothing is
 *   kept in memory. Backups do not include it
 */

import { createSerialQueue } from '../utils/serialQueue.js';

const STORAGE_KEY = 'ruleResults';

/** Today and the six days before */
const DAYS = 7;

const inTurn = createSerialQueue();

/**
 * Adds what a rule has done.
 *
 * @param {{id: string, name: string}} rule
 * @param {Object<string, number>} counts - How many tabs, by action, such as { close: 3 }
 * @returns {Promise<void>}
 */
export function addResults(rule, counts) {
  if (Object.keys(counts).length === 0) return Promise.resolve();
  return change(results => {
    const today = results[getDay()] ??= {};
    const entry = today[rule.id] ??= { counts: {} };
    entry.name = rule.name;
    for (const [action, count] of Object.entries(counts)) entry.counts[action] = (entry.counts[action] ?? 0) + count;
  });
}

/**
 * Lists what the rules did in the last seven days.
 *
 * @param {Object[]} rules - The stored rules. They are listed under the names that they have now, and
 *   those that were deleted under the last name that they had
 * @returns {Promise<{ruleId: string, name: string, counts: Object<string, number>}[]>} Those that did most first
 */
export async function getResults(rules) {
  const results = await inTurn(read);
  const byRule = new Map();
  for (const day of getDays().reverse()) {
    for (const [ruleId, { name, counts }] of Object.entries(results[day] ?? {})) {
      const sum = byRule.get(ruleId) ?? { ruleId, counts: {} };
      sum.name = rules.find(rule => rule.id === ruleId)?.name ?? name;
      for (const [action, count] of Object.entries(counts)) sum.counts[action] = (sum.counts[action] ?? 0) + count;
      byRule.set(ruleId, sum);
    }
  }
  const getTotal = ({ counts }) => Object.values(counts).reduce((sum, count) => sum + count, 0);
  return [...byRule.values()].sort((a, b) => getTotal(b) - getTotal(a));
}

/**
 * Takes back what was added for a rule today, because the user has undone it.
 *
 * @param {string} ruleId
 * @param {Object<string, number>} counts - As for addResults
 * @returns {Promise<void>}
 */
export function removeResults(ruleId, counts) {
  return change(results => {
    const entry = results[getDay()]?.[ruleId];
    if (!entry) return;
    for (const [action, count] of Object.entries(counts)) {
      entry.counts[action] = Math.max(0, (entry.counts[action] ?? 0) - count);
      if (entry.counts[action] === 0) delete entry.counts[action];
    }
    if (Object.keys(entry.counts).length === 0) delete results[getDay()][ruleId];
  });
}

/** The day as "2030-05-17", in the time zone of the user */
function getDay(daysAgo = 0) {
  const date = new Date(Date.now());
  date.setDate(date.getDate() - daysAgo);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-');
}

/** Today first */
const getDays = () => Array.from({ length: DAYS }, (_, daysAgo) => getDay(daysAgo));

async function read() {
  const { [STORAGE_KEY]: results = {} } = await chrome.storage.local.get(STORAGE_KEY);
  return results;
}

function change(update) {
  return inTurn(async () => {
    const results = await read();
    update(results);
    const days = getDays();
    const recent = Object.fromEntries(Object.entries(results).filter(([day]) => days.includes(day)));
    await chrome.storage.local.set({ [STORAGE_KEY]: recent });
  });
}

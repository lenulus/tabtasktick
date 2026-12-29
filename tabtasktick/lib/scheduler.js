// Scheduler - decides when rules run (immediate, repeat, once)
//
// The rules are the source of truth and Chrome's alarms are derived from them. Whenever the rules
// may have changed, and on every service worker start, syncRules() brings the alarms in line.
// Alarms survive the service worker, which Chrome stops after 30 idle seconds; timers do not.

import { parseDuration } from './utils/time.js';

/** Alarm names are `<prefix>:<rule ID>`. The dashboard reads the repeat alarms to show the next run. */
const REPEAT = 'rule-repeat';
const ONCE = 'rule-once';
const IMMEDIATE = 'rule-immediate';
const RULE_ALARM = /^(rule-repeat|rule-once|rule-immediate):(.+)$/;

/** Longer waits would not survive in a timer. This is also the shortest delay of an alarm. */
const WORKER_IDLE_MS = 30000;

export function isImmediateRule(rule) {
  return Boolean(rule.trigger?.immediate || rule.trigger?.type === 'immediate');
}

/** Minutes between runs, or 0 if the rule does not repeat */
function getRepeatMinutes(rule) {
  return parseDuration(rule.trigger?.repeat_every || rule.trigger?.repeat) / 60000;
}

/** Time of a rule that runs once, or null */
function getOnceTime(rule) {
  const at = rule.trigger?.once_at || rule.trigger?.once;
  const time = at ? new Date(at).getTime() : NaN;
  return Number.isNaN(time) ? null : time;
}

/**
 * When a rule runs, for showing it. Rules from older versions have triggers without a `type`.
 * @returns {{type: 'immediate'|'repeat'|'once'|'manual', every?: string|number, at?: number}}
 *   `every` is a duration as for parseDuration, `at` a timestamp
 */
export function getTrigger(rule) {
  if (isImmediateRule(rule)) return { type: 'immediate' };
  if (getRepeatMinutes(rule) > 0) return { type: 'repeat', every: rule.trigger.repeat_every || rule.trigger.repeat };
  if (getOnceTime(rule) !== null) return { type: 'once', at: getOnceTime(rule) };
  return { type: 'manual' };
}

/**
 * Create the scheduler for the rules.
 * @param {object} options
 * @param {object} options.chrome - Chrome API (alarms and storage)
 * @param {function} options.onTrigger - Called with { ruleId, type, timestamp } when a rule is to run
 * @param {number} [options.immediateDebounceMs=2000] - Default pause before an immediate rule runs
 */
export function createScheduler({ chrome, onTrigger, immediateDebounceMs = 2000 }) {
  const debounceTimers = new Map(); // ruleId -> timeoutId
  let onceLoad = null;

  async function trigger(ruleId, type) {
    try {
      await onTrigger({ ruleId, type, timestamp: Date.now() });
    } catch (error) {
      console.error(`Failed to run rule ${ruleId} (${type}):`, error);
    }
  }

  // --------------------------------------------------------------------------
  // "Once" rules that have not run yet, as a Map of rule ID to time. It is stored, because this is
  // how a time that was missed while Chrome was closed is told from one that has been used.
  // --------------------------------------------------------------------------

  function loadPendingOnce() {
    onceLoad ??= chrome.storage.local.get('scheduledTriggers')
      .then(({ scheduledTriggers = [] }) => new Map(scheduledTriggers.map(({ ruleId, time }) => [ruleId, time])))
      .catch(error => {
        onceLoad = null; // Let the next caller retry
        throw error;
      });
    return onceLoad;
  }

  function savePendingOnce(pending) {
    const scheduledTriggers = [...pending].map(([ruleId, time]) => ({ ruleId, time, type: 'once' }));
    return chrome.storage.local.set({ scheduledTriggers });
  }

  /** Run a "once" rule if its time has come and has not been used yet */
  async function runOnce(ruleId) {
    const pending = await loadPendingOnce();
    if (!(pending.get(ruleId) <= Date.now() + 1000)) return;

    // Used up before the rule runs: if the worker stops halfway, the rule must not run again
    pending.delete(ruleId);
    await savePendingOnce(pending);
    await trigger(ruleId, 'once');
  }

  /**
   * Bring the alarms in line with the rules.
   *
   * - Repeat rules keep their countdown unless their interval changed. A rule that was just
   *   switched on also runs right away.
   * - A "once" rule runs at its time, or right away if that time was set just now or was missed
   *   while Chrome was closed. Every time is used at most once.
   * - Alarms of rules that are off or gone are removed.
   *
   * @param {Array} rules - All rules
   * @param {Array} [previousRules=rules] - The rules before the change, to see what was switched on
   *   or got a new time. Leave it out if nothing should start right away.
   * @returns {Promise<string[]>} IDs of "once" rules that are on although their time has been used
   */
  async function syncRules(rules, previousRules = rules) {
    const pending = await loadPendingOnce();
    const alarms = new Map((await chrome.alarms.getAll()).map(alarm => [alarm.name, alarm]));
    const previous = new Map(previousRules.map(rule => [rule.id, rule]));
    const wanted = new Set();
    const started = [];
    const due = [];
    const used = [];

    for (const rule of rules) {
      if (!rule.enabled) continue;
      const before = previous.get(rule.id);

      if (isImmediateRule(rule)) wanted.add(`${IMMEDIATE}:${rule.id}`);

      const minutes = getRepeatMinutes(rule);
      if (minutes > 0) {
        const name = `${REPEAT}:${rule.id}`;
        wanted.add(name);
        if (alarms.get(name)?.periodInMinutes !== minutes) {
          await chrome.alarms.create(name, { delayInMinutes: minutes, periodInMinutes: minutes });
        }
        if (!before?.enabled || !getRepeatMinutes(before)) started.push(rule.id);
      }

      const time = getOnceTime(rule);
      if (time !== null) {
        const isPast = time <= Date.now();
        const isNew = !before || getOnceTime(before) !== time;
        if (isPast && !isNew && pending.get(rule.id) !== time) {
          used.push(rule.id);
          continue;
        }
        const name = `${ONCE}:${rule.id}`;
        wanted.add(name);
        pending.set(rule.id, time);
        if (isPast) due.push(rule.id);
        else await chrome.alarms.create(name, { when: time });
      }
    }

    for (const name of alarms.keys()) {
      if (RULE_ALARM.test(name) && !wanted.has(name)) await chrome.alarms.clear(name);
    }
    for (const ruleId of [...pending.keys()]) {
      if (!wanted.has(`${ONCE}:${ruleId}`)) pending.delete(ruleId);
    }
    await savePendingOnce(pending);

    // Not awaited: whoever saves a rule should not have to wait until it has run
    started.forEach(ruleId => trigger(ruleId, 'repeat'));
    due.forEach(runOnce);
    return used;
  }

  /**
   * Run an immediate rule after a pause in tab activity. Every call starts the pause again.
   * @param {string} ruleId - Rule ID
   * @param {number} [pauseMs] - Length of the pause, if not the default
   */
  async function scheduleImmediate(ruleId, pauseMs = immediateDebounceMs) {
    clearTimeout(debounceTimers.get(ruleId));
    debounceTimers.delete(ruleId);

    if (pauseMs >= WORKER_IDLE_MS) {
      await chrome.alarms.create(`${IMMEDIATE}:${ruleId}`, { when: Date.now() + pauseMs });
      return;
    }
    debounceTimers.set(ruleId, setTimeout(() => {
      debounceTimers.delete(ruleId);
      trigger(ruleId, 'immediate');
    }, pauseMs));
  }

  /**
   * Handle an alarm.
   * @param {object} alarm - Chrome alarm
   * @returns {Promise<boolean>} Whether the alarm belongs to a rule
   */
  async function handleAlarm(alarm) {
    const [, prefix, ruleId] = alarm.name.match(RULE_ALARM) || [];
    if (!ruleId) return false;

    if (prefix === ONCE) await runOnce(ruleId);
    else await trigger(ruleId, prefix === REPEAT ? 'repeat' : 'immediate');
    return true;
  }

  /** "Once" rules that have not run yet */
  async function getScheduledTriggers() {
    return [...await loadPendingOnce()].map(([ruleId, time]) => ({ ruleId, time, type: 'once' }));
  }

  return { syncRules, scheduleImmediate, handleAlarm, getScheduledTriggers };
}

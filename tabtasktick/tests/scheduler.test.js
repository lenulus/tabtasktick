// Tests for the scheduler: when do rules run?

import { jest } from '@jest/globals';
import { createScheduler } from '../lib/scheduler.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = new Date('2026-03-10T12:00:00Z').getTime();

let alarms; // name -> alarm. Survives a worker restart, as does storage
let storage;
let runs; // Every run of a rule, as '<rule ID> <type>'
let scheduler;

const chrome = {
  alarms: {
    create: async (name, { when, delayInMinutes, periodInMinutes }) => {
      alarms.set(name, { name, scheduledTime: when ?? Date.now() + delayInMinutes * MINUTE, periodInMinutes });
    },
    clear: async name => alarms.delete(name),
    getAll: async () => [...alarms.values()]
  },
  storage: {
    local: {
      get: async key => (key in storage ? { [key]: structuredClone(storage[key]) } : {}),
      set: async items => { Object.assign(storage, structuredClone(items)); }
    }
  }
};

const startWorker = () => {
  scheduler = createScheduler({ chrome, onTrigger: ({ ruleId, type }) => { runs.push(`${ruleId} ${type}`); } });
};

/** Lets time pass. Alarms fire at their time, as in Chrome; one that was missed fires at once. */
async function pass(ms) {
  const end = Date.now() + ms;
  for (;;) {
    const next = [...alarms.values()].sort((a, b) => a.scheduledTime - b.scheduledTime)[0];
    if (!next || next.scheduledTime > end) break;
    await jest.advanceTimersByTimeAsync(Math.max(0, next.scheduledTime - Date.now()));
    if (next.periodInMinutes) next.scheduledTime = Date.now() + next.periodInMinutes * MINUTE;
    else alarms.delete(next.name);
    await scheduler.handleAlarm(next);
  }
  await jest.advanceTimersByTimeAsync(end - Date.now());
}

/** Saves rules as the background does: `before` are the rules until now */
async function save(rules, before = []) {
  const used = await scheduler.syncRules(rules, before);
  await jest.advanceTimersByTimeAsync(0);
  return used;
}

const createRule = (id, trigger, extra = {}) => ({ id, name: id, enabled: true, trigger, ...extra });
const hourly = (id, extra) => createRule(id, { type: 'repeat', repeat_every: '1h' }, extra);
const once = (id, time, extra) => createRule(id, { type: 'once', once_at: new Date(time).toISOString() }, extra);

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  alarms = new Map([['snooze_next_wake', { name: 'snooze_next_wake', scheduledTime: NOW + 365 * DAY }]]);
  storage = {};
  runs = [];
  startWorker();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('repeat rules', () => {
  test('run when switched on and then at every interval', async () => {
    await save([hourly('a')]);
    expect(runs).toEqual(['a repeat']);

    await pass(HOUR);
    expect(runs).toHaveLength(2);
    await pass(2 * HOUR);
    expect(runs).toHaveLength(4);
  });

  test('older trigger formats work too', async () => {
    await save([createRule('a', { repeat: '10m' })]);
    await pass(10 * MINUTE);
    expect(runs).toEqual(['a repeat', 'a repeat']);
  });

  test('do not run, and keep their countdown, when another rule is saved, switched or deleted', async () => {
    const other = createRule('other', { type: 'manual' });
    let rules = [hourly('a'), other];
    await save(rules);
    runs = [];

    await pass(40 * MINUTE);
    const change = async changed => { await save(changed, rules); rules = changed; };
    await change([hourly('a'), { ...other, name: 'Renamed' }]);
    await change([hourly('a'), { ...other, enabled: false }]);
    await change([hourly('a')]);
    expect(runs).toEqual([]);

    await pass(20 * MINUTE);
    expect(runs).toEqual(['a repeat']);
  });

  test('do not run when they are edited themselves', async () => {
    await save([hourly('a')]);
    await pass(40 * MINUTE);
    runs = [];

    await save([hourly('a', { name: 'Renamed' })], [hourly('a')]);
    expect(runs).toEqual([]);
    await pass(20 * MINUTE);
    expect(runs).toEqual(['a repeat']);
  });

  test('a new interval restarts the countdown without running the rule', async () => {
    await save([hourly('a')]);
    runs = [];

    await save([createRule('a', { type: 'repeat', repeat_every: '15m' })], [hourly('a')]);
    expect(runs).toEqual([]);
    await pass(30 * MINUTE);
    expect(runs).toHaveLength(2);
  });

  test('stop when they are switched off or deleted', async () => {
    await save([hourly('a'), hourly('b')]);
    runs = [];

    await save([hourly('a', { enabled: false })], [hourly('a'), hourly('b')]);
    expect([...alarms.keys()]).toEqual(['snooze_next_wake']);
    await pass(DAY);
    expect(runs).toEqual([]);
  });

  test('run right away when only they are switched back on', async () => {
    const off = [hourly('a', { enabled: false }), hourly('b')];
    await save(off);
    runs = [];

    await save([hourly('a'), hourly('b')], off);
    expect(runs).toEqual(['a repeat']);
  });

  test('a worker restart does not run them or restart their countdown', async () => {
    await save([hourly('a')]);
    await pass(40 * MINUTE);
    runs = [];

    startWorker();
    await scheduler.syncRules([hourly('a')]);
    expect(runs).toEqual([]);
    await pass(20 * MINUTE);
    expect(runs).toEqual(['a repeat']);
  });

  test('alarms lost in an extension update are created again', async () => {
    await save([hourly('a')]);
    runs = [];
    alarms.clear();

    startWorker();
    await scheduler.syncRules([hourly('a')]);
    expect(runs).toEqual([]);
    await pass(HOUR);
    expect(runs).toEqual(['a repeat']);
  });

  test('an interval that cannot be read is ignored', async () => {
    await save([createRule('a', { type: 'repeat', repeat_every: 'often' }), createRule('b', { type: 'repeat', repeat_every: '0m' })]);
    await pass(DAY);
    expect(runs).toEqual([]);
  });
});

describe('"once" rules', () => {
  /** What the background does when a rule has run: check the schedules, and switch off what is used */
  const switchOffUsed = async rules => {
    const used = await scheduler.syncRules(rules);
    return rules.map(rule => (used.includes(rule.id) ? { ...rule, enabled: false } : rule));
  };

  test('run at their time, and only once', async () => {
    const rules = [once('a', NOW + HOUR)];
    await save(rules);
    expect(await scheduler.getScheduledTriggers()).toEqual([{ ruleId: 'a', time: NOW + HOUR, type: 'once' }]);

    await pass(HOUR - 1);
    expect(runs).toEqual([]);
    await pass(1);
    expect(runs).toEqual(['a once']);
    expect(await switchOffUsed(rules)).toEqual([once('a', NOW + HOUR, { enabled: false })]);

    await pass(30 * DAY);
    expect(runs).toEqual(['a once']);
  });

  test('run months ahead, not right away', async () => {
    await save([once('a', NOW + 60 * DAY)]);
    await pass(60 * DAY - 1);
    expect(runs).toEqual([]);
    await pass(1);
    expect(runs).toEqual(['a once']);
  });

  test('run right away if the new time is now or has passed', async () => {
    const rules = [once('a', NOW - 30 * 1000)];
    await save(rules);
    expect(runs).toEqual(['a once']);
    expect(await scheduler.syncRules(rules)).toEqual(['a']);
  });

  test('do not run again on worker restarts, when rules are saved, or when switched back on', async () => {
    const rules = [once('a', NOW + HOUR)];
    await save(rules);
    await pass(HOUR);
    runs = [];

    for (let i = 0; i < 3; i++) {
      startWorker();
      expect(await scheduler.syncRules(rules)).toEqual(['a']);
    }
    // Also not by a page with an older copy, in which the rule is still on
    expect(await save([...rules, hourly('b', { enabled: false })], [once('a', NOW + HOUR, { enabled: false })])).toEqual(['a']);
    expect(runs).toEqual([]);
  });

  test('run again when they get a new time', async () => {
    const used = once('a', NOW + HOUR, { enabled: false });
    await save([once('a', NOW + HOUR)]);
    await pass(HOUR);

    expect(await save([once('a', NOW + 5 * HOUR)], [used])).toEqual([]);
    await pass(4 * HOUR);
    expect(runs).toEqual(['a once', 'a once']);
  });

  test('a time missed while Chrome was closed runs at the next start, once', async () => {
    const rules = [once('a', NOW + HOUR)];
    await save(rules);

    jest.setSystemTime(NOW + 5 * HOUR); // Closed meanwhile
    startWorker();
    const start = scheduler.syncRules(rules);
    await pass(0); // Chrome also fires the missed alarm
    await start;
    expect(runs).toEqual(['a once']);
  });

  test('a rule from before the update that has already run is reported, not run', async () => {
    storage = { scheduledTriggers: [] };
    expect(await scheduler.syncRules([once('a', NOW - 3 * DAY)])).toEqual(['a']);
    expect(runs).toEqual([]);
  });

  test('do not run if they were switched off, deleted or moved to a later time', async () => {
    const before = [once('off', NOW + HOUR), once('gone', NOW + HOUR), once('later', NOW + HOUR)];
    await save(before);
    await save([once('off', NOW + HOUR, { enabled: false }), once('later', NOW + 3 * HOUR)], before);
    await pass(2 * HOUR);
    expect(runs).toEqual([]);

    // An alarm that was already on its way when the time was changed
    await scheduler.handleAlarm({ name: 'rule-once:later' });
    expect(runs).toEqual([]);
    await pass(HOUR);
    expect(runs).toEqual(['later once']);
  });

  test('a time that passed while the rule was off is not made up for', async () => {
    const off = [once('a', NOW + HOUR, { enabled: false })];
    await save(off);
    await pass(2 * HOUR);
    expect(await save([once('a', NOW + HOUR)], off)).toEqual(['a']);
    expect(runs).toEqual([]);
  });
});

describe('immediate rules', () => {
  test('run after a pause in tab activity', async () => {
    for (let i = 0; i < 3; i++) {
      await scheduler.scheduleImmediate('a');
      await pass(1500);
    }
    expect(runs).toEqual([]);
    await pass(500);
    expect(runs).toEqual(['a immediate']);
  });

  test('rules do not affect each other', async () => {
    await scheduler.scheduleImmediate('a');
    await scheduler.scheduleImmediate('b', 500);
    await pass(500);
    expect(runs).toEqual(['b immediate']);
    await pass(1500);
    expect(runs).toEqual(['b immediate', 'a immediate']);
  });

  test('a pause that is longer than the life of an idle worker survives its end', async () => {
    const rules = [createRule('a', { type: 'immediate', debounceDuration: 45 })];
    await scheduler.scheduleImmediate('a', 45000);
    await pass(30000);
    await scheduler.scheduleImmediate('a', 45000);
    expect(jest.getTimerCount()).toBe(0); // It would be lost when Chrome stops the worker

    startWorker();
    await scheduler.syncRules(rules);
    await pass(44000);
    expect(runs).toEqual([]);
    await pass(1000);
    expect(runs).toEqual(['a immediate']);
  });

  test('such a pause ends with the rule', async () => {
    const rules = [createRule('a', { type: 'immediate', debounceDuration: 45 })];
    await scheduler.scheduleImmediate('a', 45000);
    await save([], rules);
    await pass(HOUR);
    expect(runs).toEqual([]);
  });
});

test('rules that are run by hand get no schedule', async () => {
  await save([createRule('a', { on_action: true }), createRule('b', { type: 'manual' }), createRule('c', undefined)]);
  expect([...alarms.keys()]).toEqual(['snooze_next_wake']);
});

test('alarms of other features are left alone', async () => {
  expect(await scheduler.handleAlarm({ name: 'snooze_next_wake' })).toBe(false);
  await save([]);
  expect(alarms.has('snooze_next_wake')).toBe(true);
});

test('a rule that fails does not affect the others', async () => {
  const error = jest.spyOn(console, 'error').mockImplementation(() => {});
  scheduler = createScheduler({ chrome, onTrigger: async ({ ruleId }) => {
    if (ruleId === 'bad') throw new Error('broken');
    runs.push(ruleId);
  } });
  await save([hourly('bad'), hourly('good')]);
  expect(runs).toEqual(['good']);
  expect(error).toHaveBeenCalled();
  error.mockRestore();
});

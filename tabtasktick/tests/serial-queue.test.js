/**
 * Tasks in a serial queue run one at a time, and one that hangs or fails does not block the rest.
 */

import { jest } from '@jest/globals';
import { createSerialQueue } from '../services/utils/serialQueue.js';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('tasks run one at a time, in order', async () => {
  const inTurn = createSerialQueue();
  const log = [];
  const task = (name, ms) => async () => { log.push(`${name} starts`); await wait(ms); log.push(`${name} ends`); return name; };

  const results = Promise.all([inTurn(task('a', 50)), inTurn(task('b', 10)), inTurn(task('c', 0))]);
  await jest.advanceTimersByTimeAsync(100);

  expect(await results).toEqual(['a', 'b', 'c']);
  expect(log).toEqual(['a starts', 'a ends', 'b starts', 'b ends', 'c starts', 'c ends']);
});

test('a task that fails is reported to its caller only', async () => {
  const inTurn = createSerialQueue();
  const failed = inTurn(async () => { throw new Error('broken'); });
  const next = inTurn(async () => 'fine');
  await expect(failed).rejects.toThrow('broken');
  await expect(next).resolves.toBe('fine');
});

test('with a limit, a task that hangs holds up the next one only so long', async () => {
  const inTurn = createSerialQueue({ maxWaitMs: 1000 });
  const log = [];
  inTurn(() => new Promise(() => {}));
  inTurn(async () => log.push('b'));
  inTurn(async () => log.push('c'));

  await jest.advanceTimersByTimeAsync(999);
  expect(log).toEqual([]);
  await jest.advanceTimersByTimeAsync(1);
  expect(log).toEqual(['b', 'c']);
  expect(jest.getTimerCount()).toBe(0);
});

/**
 * @file serialQueue - Runs async tasks one at a time
 *
 * @module services/utils/serialQueue
 */

/**
 * Create a queue that runs async tasks one at a time, in the order they were added.
 *
 * @param {Object} [options]
 * @param {number} [options.maxWaitMs] - Longest time that a task waits for the one before it.
 *   Set this if a task can hang, so that it cannot hold up all later ones. Default: no limit.
 * @returns {function(function(): Promise): Promise} Adds a task; resolves or rejects with its result
 *
 * @example
 * const inTurn = createSerialQueue();
 * inTurn(() => save(1));
 * await inTurn(() => save(2)); // Starts after the first save has ended, also if that failed
 */
export function createSerialQueue({ maxWaitMs } = {}) {
  let last = Promise.resolve();

  return function addTask(task) {
    const result = waitFor(last, maxWaitMs).then(task);
    last = result.catch(() => {}); // The caller handles the error
    return result;
  };
}

function waitFor(promise, maxWaitMs) {
  if (maxWaitMs === undefined) return promise;

  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(resolve, maxWaitMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

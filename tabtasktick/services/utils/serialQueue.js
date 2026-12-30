/**
 * @file serialQueue - Keeps async tasks from overlapping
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

/**
 * Wrap an async function so that calls are ignored while it is still running. For buttons that
 * create something: the second click of a double click would create it twice.
 *
 * @param {function(...*): Promise} task
 * @returns {function(...*): Promise} Resolves or rejects like the task, or with undefined if ignored
 *
 * @example
 * button.addEventListener('click', ignoreWhileRunning(createCollection));
 */
export function ignoreWhileRunning(task) {
  let isRunning = false;

  return async function runUnlessRunning(...args) {
    if (isRunning) return undefined;
    isRunning = true;
    try {
      return await task(...args);
    } finally {
      isRunning = false;
    }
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

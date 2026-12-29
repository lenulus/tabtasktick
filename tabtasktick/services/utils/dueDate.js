/**
 * Due dates of tasks
 *
 * A due date is a day, not a moment. It is stored as the timestamp at which that day starts in
 * UTC, and its day has to be read in UTC as well: elsewhere it can be the day before.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Turns the value of a date field, or a due date as earlier versions stored it (a date, a date
 * and time, or a timestamp within the day), into a due date
 *
 * @param {string|number|null|undefined} value
 * @returns {number|null} Due date, or null if there is none
 *
 * @example
 * toDueDate('2030-05-17'); // → Date.UTC(2030, 4, 17)
 * toDueDate('');           // → null
 */
export function toDueDate(value) {
  if (value === null || value === undefined || value === '') return null;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : Math.floor(time / DAY_MS) * DAY_MS;
}

/**
 * Value for a date field
 *
 * @param {number|null|undefined} dueDate
 * @returns {string} For example "2030-05-17", or "" if there is no due date
 */
export function toDateInputValue(dueDate) {
  const day = toDueDate(dueDate);
  return day === null ? '' : new Date(day).toISOString().slice(0, 10);
}

/**
 * Due date as text in the user's language
 *
 * @param {number} dueDate
 * @param {Intl.DateTimeFormatOptions} [options]
 * @returns {string} For example "5/17/2030"
 */
export function formatDueDate(dueDate, options = {}) {
  return new Date(dueDate).toLocaleDateString(undefined, { ...options, timeZone: 'UTC' });
}

/**
 * Whether the day is over. A task that is due today is not overdue.
 *
 * @param {number|null|undefined} dueDate
 * @param {Date} [now]
 * @returns {boolean}
 */
export function isOverdue(dueDate, now = new Date()) {
  const day = toDueDate(dueDate);
  return day !== null && day < Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
}

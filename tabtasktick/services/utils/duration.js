/**
 * @file Lengths of time as text
 */

import { tPlural } from './i18n.js';

/**
 * A length of time in the user's language, in its largest unit
 *
 * @param {number} ms - Milliseconds. Less than a minute counts as one
 * @returns {string} For example "45 minutes", "3 hours" or "2 days"
 */
export function formatDuration(ms) {
  const minutes = Math.max(1, Math.round(ms / 60000));
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) return tPlural('common_days', days);
  if (hours > 0) return tPlural('common_hours', hours);
  return tPlural('common_minutes', minutes);
}

// Time Utilities
// Extracted from engine.v2.services.js (Phase 6.1.1)

/**
 * Parse duration string into milliseconds
 * @param {string|number} duration - Duration string (e.g., '1h', '30m', '2d') or number in ms
 * @returns {number} Duration in milliseconds
 *
 * Supported formats:
 * - '1h' -> 3600000 (1 hour)
 * - '30m' -> 1800000 (30 minutes)
 * - '2d' -> 172800000 (2 days)
 * - '1.5h' -> 5400000 (90 minutes)
 * - '5s' -> 5000 (5 seconds)
 * - 1000 -> 1000 (pass-through for numbers)
 */
export function parseDuration(duration) {
  // Pass through numbers
  if (typeof duration === 'number') return duration;

  // Return 0 for invalid input
  if (typeof duration !== 'string') return 0;

  // Define time unit multipliers
  const units = {
    s: 1000,                // seconds
    m: 60 * 1000,           // minutes
    h: 60 * 60 * 1000,      // hours
    d: 24 * 60 * 60 * 1000  // days
  };

  // Match pattern: number followed by unit (s, m, h, or d)
  const match = duration.match(/^(\d+(?:\.\d+)?)([smhd])$/);
  if (!match) return 0;

  const [, num, unit] = match;
  return parseFloat(num) * units[unit];
}

/**
 * When the weekend begins: the next Saturday at 9 AM, in the time zone of the user
 * @param {number} [now] - Timestamp
 * @returns {number} Timestamp, always later than `now`
 */
export function getNextWeekend(now = Date.now()) {
  const saturday = new Date(now);
  saturday.setDate(saturday.getDate() + (6 - saturday.getDay()));
  saturday.setHours(9, 0, 0, 0);
  if (saturday.getTime() <= now) saturday.setDate(saturday.getDate() + 7);
  return saturday.getTime();
}

/**
 * Split a duration into a whole number and a unit, as the fields of the rule editor need it
 * @param {string|number} duration - Duration as for parseDuration
 * @returns {{value: number, unit: 'm'|'h'|'d'}|null} In the unit it was entered in, or else in the
 *   largest one without a fraction: '24h' stays 24 hours, and 1800000 is 30 minutes. Null if invalid
 */
export function splitDuration(duration) {
  const ms = parseDuration(duration);
  if (!(ms > 0)) return null;

  const [, value, unit] = /^(\d+)([mhd])$/.exec(duration) || [];
  if (unit) return { value: Number(value), unit };

  const minutes = Math.max(1, Math.round(ms / 60000));
  if (minutes % 1440 === 0) return { value: minutes / 1440, unit: 'd' };
  if (minutes % 60 === 0) return { value: minutes / 60, unit: 'h' };
  return { value: minutes, unit: 'm' };
}

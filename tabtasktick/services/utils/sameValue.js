/**
 * @file sameValue - Whether two stored values are the same
 *
 * @module services/utils/sameValue
 *
 * @architecture
 * - Layer: Utility (pure function)
 * - Dependencies: None
 * - Used By: healthReport, ExportImportService, background (rules)
 */

/**
 * Compares values that can be stored, such as rules. The order of fields does not matter: Chrome sorts
 * them when it stores an object, so what was stored looks different from what was just created.
 *
 * @param {*} a
 * @param {*} b
 * @returns {boolean}
 */
export function isSameValue(a, b) {
  return toText(a) === toText(b);
}

function toText(value) {
  return JSON.stringify(value, (key, part) => (
    part && typeof part === 'object' && !Array.isArray(part)
      ? Object.fromEntries(Object.entries(part).sort(([x], [y]) => (x < y ? -1 : 1)))
      : part
  ));
}

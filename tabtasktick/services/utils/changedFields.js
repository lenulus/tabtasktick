/**
 * @file changedFields - Finds out what the user has changed in a form
 *
 * @description
 * A page does not know what was changed on another page since it was loaded. If a form saves all of
 * its fields, it undoes those changes. So read the form once when it is shown and again when it is
 * saved, and send only the difference to the background.
 *
 * @module services/utils/changedFields
 *
 * @architecture
 * - Layer: Utility (pure functions)
 * - Dependencies: None
 * - Used By: Forms of the dashboard and the side panel
 */

/**
 * Returns the fields that have another value than when the form was shown.
 *
 * Read both with the same function: a field can show a value in another form than it is stored, or
 * a default for a value that is not stored at all, and neither is a change.
 *
 * @param {Object} shown - Fields when the form was shown
 * @param {Object} edited - Fields when it is saved
 * @returns {Object} The part of `edited` that differs
 *
 * @example
 * const shown = readForm(form);
 * // Later, when the user saves
 * await sendMessage({ action: 'updateTask', id, updates: getChangedFields(shown, readForm(form)) });
 */
export function getChangedFields(shown, edited) {
  return Object.fromEntries(Object.entries(edited).filter(
    ([field, value]) => JSON.stringify(value) !== JSON.stringify(shown[field])
  ));
}

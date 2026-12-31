/**
 * @file undo - The button "Undo" that is shown after something was done
 *
 * @module services/utils/undo
 *
 * @architecture
 * - Layer: Utility
 * - Dependencies: messages, i18n
 * - Used By: popup, dashboard. The background does the work (see UndoService)
 */

import { t, tPlural } from './i18n.js';
import { sendMessage } from './messages.js';

/**
 * Takes back what was done, when the user clicks "Undo".
 *
 * @param {string[]} undoIds - From the answer of the background, the oldest first
 * @returns {Promise<{success: boolean, message: string, type: 'success'|'warning'|'error'}>} What to tell the user
 */
export async function undo(undoIds) {
  try {
    const { failed } = await sendMessage({ action: 'undo', undoIds });
    return failed > 0
      ? { success: true, message: tPlural('undo_incomplete', failed), type: 'warning' }
      : { success: true, message: t('undo_done'), type: 'success' };
  } catch (error) {
    console.error('Failed to undo:', error);
    return { success: false, message: error.message, type: 'error' };
  }
}

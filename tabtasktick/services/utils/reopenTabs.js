/**
 * @file reopenTabs - The buttons "Reopen" and "Reopen All" of closed tabs
 *
 * @module services/utils/reopenTabs
 *
 * @architecture
 * - Layer: Utility
 * - Dependencies: messages, i18n
 * - Used By: popup, dashboard. The background does the work (see ClosedTabsService)
 */

import { tPlural } from './i18n.js';
import { sendMessage } from './messages.js';

/** Every tab loads its page */
const MAX_WITHOUT_ASKING = 20;

/**
 * Opens closed tabs again. Asks the user first if there are many.
 *
 * @param {string[]} ids - From the message `getClosedTabs`
 * @returns {Promise<{reopened: {id: string, tabId: number}[], message: string|null, type: 'success'|'warning'|'error'}>}
 *   What was opened, and what to tell the user. Nothing (null) if they said no, or after a double click
 */
export async function reopenTabs(ids) {
  const nothing = { reopened: [], message: null, type: 'success' };
  if (ids.length === 0) return nothing;
  if (ids.length > MAX_WITHOUT_ASKING && !confirm(tPlural('dashboard_closed_confirmReopen', ids.length))) return nothing;

  try {
    const { reopened, failed } = await sendMessage({ action: 'reopenClosedTabs', ids });
    if (failed.length > 0) {
      return { reopened, message: tPlural('dashboard_closed_failed', failed.length, failed[0].error), type: 'warning' };
    }
    return reopened.length > 0
      ? { reopened, message: tPlural('dashboard_closed_reopened', reopened.length), type: 'success' }
      : nothing;
  } catch (error) {
    console.error('Failed to reopen tabs:', error);
    return { reopened: [], message: tPlural('dashboard_closed_failed', ids.length, error.message), type: 'error' };
  }
}

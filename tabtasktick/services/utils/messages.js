/**
 * @file Messages from the pages of the extension to its background
 */

/**
 * Sends a message to the background and returns its reply.
 *
 * Rejects if the background reports an error, so that nobody takes a failure for a success.
 * A reply can still say that only a part was done (for example `failed` or `errors`).
 *
 * @param {Object} message - The message, with its `action`
 * @returns {Promise<any>} The reply
 * @throws {Error} With the message of the background
 *
 * @example
 * await sendMessage({ action: 'deleteTask', id });
 * showNotification(t('dashboard_tasks_deleted'), 'success'); // Only if it was deleted
 */
export async function sendMessage(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (response?.error) throw new Error(response.error);
  return response;
}

/**
 * Close Duplicates Core Service
 *
 * Internal implementation for closing duplicate tabs.
 * DO NOT call directly - use DeduplicationOrchestrator instead.
 *
 * Part of Phase 8.2 Architectural Remediation.
 */

import { pickCopyToKeep, selectCopiesToClose } from '../selection/selectDuplicates.js';
import { cancelClosing, expectClosing } from './ClosedTabsService.js';
import { removeTabs } from '../utils/closingTabs.js';

/**
 * Close duplicate tabs based on keep strategy (INTERNAL)
 *
 * This is the core implementation. All callers should use
 * DeduplicationOrchestrator which handles scope and dupeKey generation.
 *
 * @param {Array} tabs - Tabs with dupeKey property for grouping duplicates (none if still loading)
 * @param {string} strategy - The copy to keep, as `keep` for selectCopiesToClose
 * @param {boolean} dryRun - If true, return preview without executing
 * @param {object} chromeApi - Chrome API object (for dependency injection in tests)
 * @param {object} [options] - focusedWindowId and protectPinned, as for selectCopiesToClose, closedBy,
 *   as for ClosedTabsService.expectClosing, and onlyClose, as for DeduplicationOrchestrator.deduplicate
 * @returns {Promise<Array>} Results array with { tabId, action, success, details } or { error }
 */
export async function closeDuplicatesCore(tabs, strategy = 'oldest', dryRun = false, chromeApi = chrome, options = {}) {
  const results = [];
  const keep = strategy || 'oldest';

  const copies = selectCopiesToClose(tabs, { ...options, keep })
    .filter(tab => !options.onlyClose || options.onlyClose.has(tab.id));
  if (!dryRun) {
    await expectClosing(copies.map(tab => tab.id), options.closedBy);
    await showCopiesThatStay(tabs, copies, chromeApi);
  }

  for (const tab of copies) {
    try {
      if (!dryRun) {
        await removeTabs(tab.id, chromeApi);
      }
      results.push({
        tabId: tab.id,
        action: 'close-duplicates',
        success: true,
        details: {
          closed: tab.id,
          dupeKey: tab.dupeKey,
          strategy: keep
        }
      });
    } catch (error) {
      cancelClosing(tab.id);
      results.push({
        tabId: tab.id,
        action: 'close-duplicates',
        success: false,
        error: error.message
      });
    }
  }

  return results;
}

/**
 * Takes the user along when the copy in front of them is closed: Chrome would show the tab next to it.
 * This happens before anything is closed, so that Chrome does not even load that one.
 *
 * Another window comes to the front only while Chrome is in front itself. A rule can run while the user
 * works in another program.
 *
 * @param {Array} tabs - All tabs that were compared
 * @param {Array} copies - Those that are about to be closed
 * @param {object} chromeApi - Chrome API object
 */
async function showCopiesThatStay(tabs, copies, chromeApi) {
  const closing = new Set(copies.map(tab => tab.id));

  for (const { dupeKey, windowId } of copies.filter(tab => tab.active)) {
    const staying = tabs.filter(tab => tab.dupeKey === dupeKey && !closing.has(tab.id));
    if (staying.length === 0) continue;

    try {
      const inSameWindow = staying.find(tab => tab.windowId === windowId);
      if (inSameWindow) {
        await chromeApi.tabs.update(inSameWindow.id, { active: true });
        continue;
      }
      const inFront = await chromeApi.windows.getLastFocused();
      if (inFront.id !== windowId || !inFront.focused) continue;
      const copy = pickCopyToKeep(staying, { keep: 'preferred' });
      await chromeApi.tabs.update(copy.id, { active: true });
      await chromeApi.windows.update(copy.windowId, { focused: true });
    } catch (error) {
      console.error('Could not show the copy that stays:', error);
    }
  }
}

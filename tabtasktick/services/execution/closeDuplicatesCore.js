/**
 * Close Duplicates Core Service
 *
 * Internal implementation for closing duplicate tabs.
 * DO NOT call directly - use DeduplicationOrchestrator instead.
 *
 * Part of Phase 8.2 Architectural Remediation.
 */

import { selectCopiesToClose } from '../selection/selectDuplicates.js';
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
  if (!dryRun) await expectClosing(copies.map(tab => tab.id), options.closedBy);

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

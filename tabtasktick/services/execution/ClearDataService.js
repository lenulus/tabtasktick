/**
 * ClearDataService - Deletes everything that the extension has stored
 *
 * Everything means: collections with their tabs and tasks, snoozed and closed tabs, rules, settings,
 * statistics, the backup schedule, and all alarms. Backup files stay in the Downloads folder: they are the user's
 * own files.
 *
 * Some services keep a copy of their data in memory. Each of them has to drop it here, or it would
 * write the deleted data back with its next change.
 *
 * ARCHITECTURE:
 * - Layer: Execution Service
 * - Dependencies: SnoozeService, ClosedTabsService, ProgressiveSyncService, WindowService,
 *   TabTimeService, db
 * - Used By: background message handler, which keeps rules and settings in memory itself
 */

import * as SnoozeService from './SnoozeService.js';
import { clearClosedTabs } from './ClosedTabsService.js';
import * as ProgressiveSyncService from './ProgressiveSyncService.js';
import * as WindowService from './WindowService.js';
import * as TabTimeService from './TabTimeService.js';
import { clearAllData as clearDatabase } from '../utils/db.js';

/**
 * Deletes all stored data and alarms.
 *
 * @returns {Promise<void>}
 * @throws {Error} If some of it could not be deleted. It is safe to try again
 */
export async function clearAllData() {
  await SnoozeService.deleteAllSnoozedTabs();
  await clearClosedTabs();

  await clearDatabase();
  await chrome.storage.session.clear(); // Is read again by the next step
  await ProgressiveSyncService.refreshAllSettings();
  WindowService.clearCollectionCache();

  TabTimeService.reset(); // Stops it from storing what it has in memory
  await chrome.storage.local.clear();
  TabTimeService.reset(); // The user may have switched tabs meanwhile: then it has read the old times again
  await chrome.storage.session.clear();
  await chrome.alarms.clearAll();
}

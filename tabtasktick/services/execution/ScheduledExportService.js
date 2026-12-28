/**
 * @file ScheduledExportService - Automatic backup system with scheduled snapshots
 *
 * @description
 * The ScheduledExportService provides automatic periodic backups of TabMaster Pro data
 * to the user's Downloads folder. It implements a "set and forget" backup system that
 * creates full snapshots (tabs, windows, groups, rules, settings, snoozed tabs) at
 * configurable intervals (hourly, daily, weekly) with automatic cleanup of old backups.
 *
 * The service follows a storage-optimized architecture: backup files are saved to disk
 * via chrome.downloads API (unlimited storage), while only lightweight metadata (~1KB
 * per backup) is tracked in chrome.storage.local. This allows tracking dozens of backups
 * without hitting Chrome's storage quota.
 *
 * Key features include manual on-demand backups and retention policy enforcement (keeps last
 * 5 backups by default). The service delegates actual snapshot creation to
 * ExportImportService (reuses existing export logic) and manages only the scheduling,
 * download tracking, and cleanup concerns.
 *
 * Rules that keep the schedule reliable:
 * - The stored `nextRun` is the source of truth. One alarm is derived from it, so an alarm
 *   that Chrome dropped (extension update, browser restart) can be rebuilt at any time.
 * - Starting the service worker never moves `nextRun`. Only a finished backup or a change of
 *   settings does.
 * - A backup counts only once its file is saved. A failed one is retried, never recorded, and
 *   never pushes an older backup out of the retention limit.
 *
 * Implemented during Phase 8.4 to provide disaster recovery for power users managing
 * 200+ tabs across multiple windows.
 *
 * @module services/execution/ScheduledExportService
 *
 * @architecture
 * - Layer: Execution Service (Orchestrator)
 * - Dependencies:
 *   - ExportImportService (snapshot creation - reuses export logic)
 *   - chrome.downloads (file storage - unlimited)
 *   - chrome.alarms (one alarm for the next backup)
 *   - chrome.storage.local (metadata only - <5KB)
 * - Used By: Background message handlers, Dashboard backup UI
 * - Pattern: Orchestrator - delegates execution, manages scheduling
 *
 * @example
 * // Enable daily backups at 2:00 AM
 * import * as ScheduledExportService from './services/execution/ScheduledExportService.js';
 *
 * await ScheduledExportService.enableScheduledExports({
 *   frequency: 'daily',
 *   time: '02:00',
 *   retention: 5
 * });
 *
 * @example
 * // Trigger manual backup immediately
 * const result = await ScheduledExportService.triggerManualBackup(getExportContext);
 * if (result.success) {
 *   console.log(`Backup saved: ${result.filename}`);
 * }
 */

import * as ExportImportService from '../ExportImportService.js';

// Storage keys
const CONFIG_KEY = 'scheduled_export_config';
const HISTORY_KEY = 'backup_history';

// Alarm name
const ALARM_NAME = 'scheduled_backup';

const FREQUENCIES = ['hourly', 'daily', 'weekly'];
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

// Shortest wait before a scheduled backup. An overdue one is usually noticed while Chrome is
// starting, when only part of the session has been reopened.
const MIN_DELAY_MS = MINUTE_MS;
const RETRY_DELAY_MS = HOUR_MS;

const DOWNLOAD_TIMEOUT_MS = 30 * 1000;
const DOWNLOAD_POLL_MS = 200;

// Default configuration
const DEFAULT_CONFIG = {
  enabled: false,
  frequency: 'daily', // 'hourly', 'daily', 'weekly'
  time: null, // Time of day for daily/weekly backups (HH:MM format)
  retention: 5, // Keep last 5 backups (fixed)
  lastRun: null,
  nextRun: null, // When the next scheduled backup is due
  lastError: null // Why the last scheduled backup failed, until one succeeds
};

// Service state
let initPromise = null;
let scheduledRun = null; // The scheduled backup in progress, if any
let storageUpdates = Promise.resolve();

/**
 * Initializes the ScheduledExportService.
 *
 * Makes sure the alarm for the next backup exists. Call this every time the background
 * service worker starts, not only from onInstalled/onStartup: Chrome clears alarms when an
 * extension updates and may drop them at other times. A backup that was missed runs about a
 * minute later.
 *
 * Safe to call repeatedly: it never moves a backup that is already scheduled.
 *
 * @returns {Promise<void>}
 *
 * @example
 * // At the top level of the background service worker
 * import * as ScheduledExportService from './services/execution/ScheduledExportService.js';
 *
 * ScheduledExportService.initialize().catch(error => console.error('Failed to schedule backups:', error));
 */
export function initialize() {
  if (!initPromise) {
    initPromise = restoreSchedule().catch(error => {
      initPromise = null; // Let the next caller retry
      throw error;
    });
  }
  return initPromise;
}

/**
 * Enables scheduled backups with specified configuration.
 *
 * Saves the configuration and schedules the next backup. Daily and weekly backups run at the
 * configured local time, weekly ones on the weekday they were first due. Hourly backups run
 * an hour from now and every hour after that, whatever the configured time.
 *
 * @param {Object} config - Backup configuration
 * @param {boolean} config.enabled - Whether backups are enabled (forced to true)
 * @param {string} config.frequency - Backup frequency: 'hourly', 'daily', or 'weekly'
 * @param {string} [config.time] - Time of day in HH:MM format (e.g., '02:00' for 2 AM). Defaults to the current time.
 * @param {number} [config.retention=5] - Number of recent backups to keep (older ones auto-deleted)
 *
 * @returns {Promise<void>}
 *
 * @throws {Error} If the frequency is unknown or the settings cannot be saved
 *
 * @example
 * // Daily backups at 2:00 AM, keep last 7
 * await enableScheduledExports({
 *   frequency: 'daily',
 *   time: '02:00',
 *   retention: 7
 * });
 *
 * @example
 * // Hourly backups starting now, keep last 24
 * await enableScheduledExports({
 *   frequency: 'hourly',
 *   retention: 24
 * });
 *
 * @example
 * // Weekly backups at midnight, the first one a week from today
 * await enableScheduledExports({
 *   frequency: 'weekly',
 *   time: '00:00',
 *   retention: 4
 * });
 */
export async function enableScheduledExports(config) {
  if (!FREQUENCIES.includes(config.frequency)) {
    throw new Error(`Unknown backup frequency: ${config.frequency}`);
  }
  await initialize();

  const now = Date.now();
  const { config: saved } = await updateStored(({ config: current }) => {
    const updated = {
      ...current,
      ...config,
      time: config.time || formatTime(now),
      enabled: true,
      lastError: null
    };
    return { config: { ...updated, nextRun: getNextRun(updated, now) } };
  });
  await setAlarm(saved.nextRun);

  console.log(`ScheduledExportService: Enabled ${saved.frequency} backups, next at ${new Date(saved.nextRun).toLocaleString()}`);
}

/**
 * Disables scheduled backups and clears the alarm.
 *
 * Existing backup files and metadata are preserved - only future automatic backups
 * are prevented. Manual backups can still be triggered.
 *
 * @returns {Promise<void>}
 *
 * @example
 * // Stop automatic backups
 * await disableScheduledExports();
 * console.log('Automatic backups disabled (existing backups preserved)');
 */
export async function disableScheduledExports() {
  await initialize();
  await updateStored(({ config }) => ({
    config: { ...config, enabled: false, nextRun: null, lastError: null }
  }));
  await chrome.alarms.clear(ALARM_NAME);

  console.log('ScheduledExportService: Disabled');
}

/**
 * Retrieves current backup configuration from storage.
 *
 * Returns configuration including enabled status, frequency, time, retention policy, and
 * when backups last ran and will run next. If no configuration exists, returns default
 * configuration (disabled, daily, no time set, retain 5 backups).
 *
 * @returns {Promise<Object>} Backup configuration
 * @returns {boolean} return.enabled - Whether scheduled backups are enabled
 * @returns {string} return.frequency - Backup frequency ('hourly', 'daily', 'weekly')
 * @returns {string|null} return.time - Scheduled time in HH:MM format (null if never set)
 * @returns {number} return.retention - Number of backups to keep
 * @returns {number|null} return.lastRun - Timestamp of last backup (null if never run)
 * @returns {number|null} return.nextRun - When the next scheduled backup is due (null if disabled)
 * @returns {string|null} return.lastError - Why the last scheduled backup failed (null once one succeeds)
 *
 * @example
 * // Check current backup settings
 * const config = await getScheduledExportConfig();
 * if (config.enabled) {
 *   console.log(`Backups run ${config.frequency} at ${config.time}, keeping ${config.retention} backups`);
 * }
 */
export async function getScheduledExportConfig() {
  await initialize();
  return (await readStored()).config;
}

/**
 * Triggers an immediate manual backup (bypasses schedule).
 *
 * Creates a full snapshot and downloads it to the Downloads folder immediately,
 * regardless of schedule settings. Useful for "Backup Now" buttons in UI or
 * before major operations. The backup is tracked in history and counts toward
 * retention policy (may trigger cleanup of old backups).
 *
 * The schedule itself is not affected.
 *
 * @param {Function} getExportContext - Async function returning `{ state, tabTimeData }`: the
 *   background's loaded state (rules, settings, statistics) and its tab time Map
 *
 * @returns {Promise<Object>} Backup result
 * @returns {boolean} return.success - Whether backup succeeded
 * @returns {number} [return.downloadId] - Chrome download ID (if successful)
 * @returns {string} [return.filename] - Generated filename (if successful)
 * @returns {number} [return.size] - Backup size in bytes (if successful)
 * @returns {number} [return.tabCount] - Number of tabs backed up (if successful)
 * @returns {number} [return.windowCount] - Number of windows backed up (if successful)
 * @returns {string} [return.error] - Error message (if failed)
 *
 * @example
 * // Trigger backup from background message handler
 * const result = await triggerManualBackup(getExportContext);
 * if (result.success) {
 *   console.log(`Manual backup saved: ${result.filename} (${result.tabCount} tabs)`);
 * } else {
 *   console.error(`Backup failed: ${result.error}`);
 * }
 */
export async function triggerManualBackup(getExportContext) {
  console.log('ScheduledExportService: Manual backup triggered');

  try {
    await initialize();
    const backup = await performBackup(getExportContext);
    return { success: true, ...backup };
  } catch (error) {
    console.error('ScheduledExportService: Manual backup failed:', error);
    return { success: false, error: error.message };
  }
}

/**
 * Retrieves list of tracked backup downloads from storage.
 *
 * Returns metadata for all tracked backups (not the actual files). Each entry
 * includes download ID, timestamp, filename, size, tab count, window count, and
 * whether the backup was automatic or manual. Useful for displaying backup history
 * in Dashboard UI.
 *
 * @returns {Promise<Array>} Array of backup metadata objects
 * @returns {number} return[].downloadId - Chrome download ID
 * @returns {number} return[].timestamp - Unix timestamp when backup was created
 * @returns {string} return[].filename - Filename (e.g., 'tabmaster-backup-2025-01-15T14-30-00.json')
 * @returns {number} return[].size - Backup size in bytes
 * @returns {number} return[].tabCount - Number of tabs in backup
 * @returns {number} return[].windowCount - Number of windows in backup
 * @returns {boolean} return[].automatic - Whether backup was automatic (true) or manual (false)
 *
 * @example
 * // Display backup history in UI
 * const backups = await getBackupHistory();
 * backups.forEach(backup => {
 *   const date = new Date(backup.timestamp);
 *   const sizeMB = (backup.size / 1024 / 1024).toFixed(2);
 *   console.log(`${date.toLocaleString()}: ${backup.tabCount} tabs, ${sizeMB} MB`);
 * });
 */
export async function getBackupHistory() {
  return (await readStored()).history;
}

/**
 * Deletes a backup from tracking and optionally from disk.
 *
 * Removes backup metadata from storage. If deleteFile=true, also removes the
 * actual backup file from the Downloads folder and Chrome's download history.
 * This is used for manual deletion ("Delete" button in UI) or automatic cleanup
 * (retention policy enforcement).
 *
 * @param {number} downloadId - Chrome download ID to delete
 * @param {boolean} [deleteFile=false] - Whether to also delete file from Downloads folder
 *
 * @returns {Promise<void>}
 *
 * @example
 * // Remove from tracking only (keep file)
 * await deleteBackup(123, false);
 *
 * @example
 * // Remove from tracking and delete file
 * await deleteBackup(123, true);
 */
export async function deleteBackup(downloadId, deleteFile = false) {
  await updateStored(({ history }) => ({
    history: history.filter(backup => backup.downloadId !== downloadId)
  }));

  if (deleteFile) {
    await deleteBackupFile(downloadId);
  }

  console.log(`ScheduledExportService: Removed backup ${downloadId} from tracking`);
}

/**
 * Handles the chrome.alarms event for scheduled backups.
 *
 * This function should be called from the chrome.alarms.onAlarm listener in the background
 * service worker for the 'scheduled_backup' alarm.
 *
 * The alarm is only a trigger: a backup runs if the stored schedule says one is due, and
 * never twice at once. If it fails, it is retried an hour later until it succeeds.
 *
 * @param {Object} alarm - Chrome alarm object with name and scheduledTime properties
 * @param {Function} getExportContext - Async function returning `{ state, tabTimeData }`, as
 *   for triggerManualBackup(). It must wait for the background's state to be loaded.
 *
 * @returns {Promise<void>}
 *
 * @example
 * // In background service worker
 * import * as ScheduledExportService from './services/execution/ScheduledExportService.js';
 * import { safeAsyncListener } from './services/utils/listeners.js';
 *
 * chrome.alarms.onAlarm.addListener(safeAsyncListener(async (alarm) => {
 *   if (alarm.name === 'scheduled_backup') {
 *     await ScheduledExportService.handleAlarm(alarm, getExportContext);
 *   }
 * }));
 */
export async function handleAlarm(alarm, getExportContext) {
  if (alarm.name !== ALARM_NAME) return;

  await initialize();
  if (!scheduledRun) {
    scheduledRun = runScheduledBackup(alarm, getExportContext).finally(() => {
      scheduledRun = null;
    });
  }
  await scheduledRun;
}

// --- Private Helper Functions ---

/**
 * Makes sure the alarm for the next backup exists, without moving the backup.
 */
async function restoreSchedule() {
  let { config } = await readStored();
  if (!config.enabled) return;

  if (!config.nextRun) {
    // Saved by a version that did not store the next run: continue from the last backup
    ({ config } = await updateStored(({ config: current }) => {
      const from = current.lastRun || Date.now();
      const updated = { ...current, time: current.time || formatTime(from) };
      return { config: { ...updated, nextRun: getNextRun(updated, from) } };
    }));
    await chrome.alarms.clear('scheduled_backup_cleanup'); // Every backup cleans up by itself now
  } else if (await chrome.alarms.get(ALARM_NAME)) {
    return;
  }

  await setAlarm(config.nextRun);
}

/**
 * Runs the scheduled backup if it is due, then schedules the next one or a retry.
 */
async function runScheduledBackup(alarm, getExportContext) {
  const { config } = await readStored();
  if (!config.enabled) return;

  const now = Math.max(Date.now(), alarm.scheduledTime || 0);
  if (config.nextRun > now) {
    await setAlarm(config.nextRun);
    return;
  }

  try {
    await performBackup(getExportContext, config.nextRun);
  } catch (error) {
    console.error('ScheduledExportService: Scheduled backup failed, retrying in an hour:', error);
    const { config: current } = await updateStored(({ config: latest }) => ({
      config: { ...latest, lastError: latest.enabled ? error.message : null }
    }));
    if (current.enabled) await setAlarm(Date.now() + RETRY_DELAY_MS);
  }
}

/**
 * Creates a full snapshot, saves it, records it and applies the retention limit.
 * @param {Function} getExportContext - Async function returning `{ state, tabTimeData }`
 * @param {number|null} [due=null] - For a scheduled backup, the `nextRun` it was due at
 * @returns {Promise<Object>} Backup metadata, as stored in the history
 */
async function performBackup(getExportContext, due = null) {
  const automatic = due !== null;
  console.log(`ScheduledExportService: Starting ${automatic ? 'automatic' : 'manual'} backup...`);

  const { state, tabTimeData } = await getExportContext();
  const exportData = await ExportImportService.exportData(
    {
      scope: 'all-windows',
      format: 'json',
      includeRules: true,
      includeSnoozed: true,
      includeSettings: true,
      includeStatistics: true,
      includeCollections: true // Include collections and tasks from IndexedDB
    },
    state,
    tabTimeData
  );

  const backup = await saveToDownloads(exportData, automatic);

  // One write, so a worker stopped here cannot leave the backup recorded but still due
  const stored = await updateStored(({ config, history }) => ({
    config: {
      ...config,
      lastRun: backup.timestamp,
      lastError: null,
      // Unless the schedule was changed while the backup ran
      nextRun: automatic && config.nextRun === due
        ? getNextRun(config, due, Math.max(due, backup.timestamp))
        : config.nextRun
    },
    history: [...history, backup]
  }));
  if (automatic && stored.config.enabled) await setAlarm(stored.config.nextRun);

  await deleteOldBackups(stored);

  console.log(`ScheduledExportService: Backup complete (downloadId: ${backup.downloadId})`);
  return backup;
}

/**
 * Saves a snapshot to the Downloads folder.
 * @param {Object} exportData - Full export data
 * @param {boolean} automatic - Whether this is an automatic backup
 * @returns {Promise<Object>} Backup metadata with downloadId
 * @throws {Error} If the file could not be saved
 */
async function saveToDownloads(exportData, automatic) {
  // Convert snapshot to JSON string
  const jsonString = JSON.stringify(exportData, null, 2);

  // Generate filename with timestamp
  const date = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const filename = `tabmaster-backup-${date}.json`;

  // Create data URL (service workers don't have URL.createObjectURL)
  const dataUrl = 'data:application/json;charset=utf-8,' + encodeURIComponent(jsonString);

  // Download to Downloads folder (no saveAs = automatic save)
  const downloadId = await chrome.downloads.download({
    url: dataUrl,
    filename,
    saveAs: false, // Auto-save to Downloads
    conflictAction: 'uniquify' // Add number if file exists
  });
  await waitForDownload(downloadId);

  return {
    downloadId,
    timestamp: Date.now(),
    filename,
    size: jsonString.length, // Size in bytes
    tabCount: exportData.session.tabs.length,
    windowCount: exportData.session.windows.length,
    automatic
  };
}

/**
 * Waits until a download has been saved. chrome.downloads.download() resolves as soon as the
 * download starts, so a full disk or a missing folder only shows up afterwards.
 * @param {number} downloadId - Chrome download ID
 * @returns {Promise<void>}
 * @throws {Error} If the download was interrupted
 */
async function waitForDownload(downloadId) {
  const deadline = Date.now() + DOWNLOAD_TIMEOUT_MS;

  while (Date.now() < deadline) {
    const [download] = await chrome.downloads.search({ id: downloadId });
    if (download?.state === 'complete') return;
    if (download?.state === 'interrupted') {
      await chrome.downloads.erase({ id: downloadId }); // Leave no failed entry behind per retry
      throw new Error(download.error || 'Download interrupted');
    }
    await new Promise(resolve => setTimeout(resolve, DOWNLOAD_POLL_MS));
  }

  console.warn(`ScheduledExportService: Download ${downloadId} is still in progress, assuming it will finish`);
}

/**
 * Deletes the oldest backups beyond the retention limit (0 keeps everything).
 * @param {Object} stored - Stored `{ config, history }`
 * @returns {Promise<void>}
 */
async function deleteOldBackups({ config, history }) {
  if (!config.retention || history.length <= config.retention) return;

  const expired = [...history]
    .sort((a, b) => a.timestamp - b.timestamp)
    .slice(0, -config.retention);
  for (const backup of expired) {
    await deleteBackupFile(backup.downloadId);
  }

  const expiredIds = new Set(expired.map(backup => backup.downloadId));
  await updateStored(({ history: current }) => ({
    history: current.filter(backup => !expiredIds.has(backup.downloadId))
  }));
  console.log(`ScheduledExportService: Cleaned up ${expired.length} old backups`);
}

/**
 * Deletes a backup file from disk and from Chrome's download history.
 * A file that is already gone is not an error.
 */
async function deleteBackupFile(downloadId) {
  try {
    await chrome.downloads.removeFile(downloadId);
    await chrome.downloads.erase({ id: downloadId });
    console.log(`ScheduledExportService: Deleted backup file for downloadId ${downloadId}`);
  } catch (error) {
    console.log(`ScheduledExportService: Could not delete file for downloadId ${downloadId}:`, error.message);
  }
}

/**
 * Returns the first scheduled time later than `after`, in the series that starts at `from`.
 *
 * Daily and weekly runs step by calendar day, so the local time of day and the weekday stay
 * the same when the clocks change.
 *
 * @param {Object} config - Backup configuration with `frequency` and `time`
 * @param {number} from - A time in the series: now for a new schedule, else the run that was due
 * @param {number} [after=from] - The result is later than this
 * @returns {number} Timestamp in milliseconds
 */
function getNextRun({ frequency, time }, from, after = from) {
  if (frequency === 'hourly') {
    return from + (Math.floor((after - from) / HOUR_MS) + 1) * HOUR_MS;
  }

  const [hours, minutes] = time.split(':').map(Number);
  const next = new Date(from);
  next.setHours(hours, minutes, 0, 0);
  while (next.getTime() <= after) {
    next.setDate(next.getDate() + (frequency === 'weekly' ? 7 : 1));
    next.setHours(hours, minutes, 0, 0); // Again: a skipped hour moves the time on that day
  }
  return next.getTime();
}

/**
 * Formats a timestamp as a local HH:MM time of day.
 */
function formatTime(timestamp) {
  const date = new Date(timestamp);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/**
 * Sets the alarm for the next backup, replacing any earlier one.
 */
async function setAlarm(when) {
  await chrome.alarms.create(ALARM_NAME, { when: Math.max(when, Date.now() + MIN_DELAY_MS) });
}

/**
 * Reads the configuration and history from storage.
 * @returns {Promise<{config: Object, history: Object[]}>}
 */
async function readStored() {
  const data = await chrome.storage.local.get([CONFIG_KEY, HISTORY_KEY]);
  return {
    config: { ...DEFAULT_CONFIG, ...data[CONFIG_KEY] },
    history: data[HISTORY_KEY] || []
  };
}

/**
 * Changes the stored configuration and/or history. Updates run one after another, so a
 * finishing backup cannot overwrite settings that were changed while it ran.
 * @param {Function} change - Receives the stored `{ config, history }`, returns the parts to save
 * @returns {Promise<{config: Object, history: Object[]}>} The stored values after the change
 */
function updateStored(change) {
  const update = storageUpdates.then(async () => {
    const stored = await readStored();
    const changed = change(stored);
    const items = {};
    if (changed.config) items[CONFIG_KEY] = changed.config;
    if (changed.history) items[HISTORY_KEY] = changed.history;
    await chrome.storage.local.set(items);
    return { ...stored, ...changed };
  });
  storageUpdates = update.catch(() => {}); // A failed update must not block later ones
  return update;
}

/**
 * Validates that a backup file still exists in the Downloads folder.
 *
 * Checks if the backup file referenced by metadata still exists on disk and in
 * Chrome's download history. Useful for detecting manually deleted files or
 * detecting when files were moved/renamed outside of TabMaster Pro.
 *
 * Returns detailed status including file existence, download history presence,
 * file path, size, and download state.
 *
 * @param {Object} backup - Backup metadata object (from getBackupHistory)
 * @param {number} backup.downloadId - Chrome download ID to validate
 *
 * @returns {Promise<Object>} Validation result
 * @returns {boolean} return.exists - Whether file exists on disk
 * @returns {boolean} return.inHistory - Whether download ID exists in Chrome history
 * @returns {string} [return.path] - Full file path (if in history)
 * @returns {number} [return.fileSize] - Actual file size in bytes (if in history)
 * @returns {string} [return.state] - Download state: 'complete', 'interrupted', etc. (if in history)
 *
 * @example
 * // Check if backup file still exists
 * const backups = await getBackupHistory();
 * const backup = backups[0];
 * const validation = await validateBackup(backup);
 * if (!validation.exists) {
 *   console.log('Backup file was deleted manually');
 * }
 *
 * @example
 * // Validate all backups and find missing files
 * const backups = await getBackupHistory();
 * for (const backup of backups) {
 *   const validation = await validateBackup(backup);
 *   if (!validation.exists) {
 *     console.warn(`Missing: ${backup.filename}`);
 *   }
 * }
 */
export async function validateBackup(backup) {
  const downloads = await chrome.downloads.search({ id: backup.downloadId });

  if (downloads.length === 0) {
    return {
      exists: false,
      inHistory: false
    };
  }

  const download = downloads[0];
  return {
    exists: download.exists !== false,
    inHistory: true,
    path: download.filename,
    fileSize: download.fileSize,
    state: download.state
  };
}

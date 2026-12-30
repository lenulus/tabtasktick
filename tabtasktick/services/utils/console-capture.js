/**
 * Console log level filtering, and a recorder for the last messages
 *
 * Uses reference swapping (not wrapping) to preserve caller info in DevTools.
 * Respects developer mode and log level settings from chrome.storage.
 *
 * The recorder is for problems that are hard to diagnose: it keeps the last messages of a surface,
 * also those that the log level hides, so that they can be extracted after something went wrong
 * ("Copy All Logs" in the test panel, "Copy Debug Info" in the popup). Recording needs a wrapper, so
 * DevTools shows this file next to a message. Each recorded message says where it came from.
 * Only the background and the test panel record.
 *
 * Storage schema:
 * {
 *   developerMode: false,        // default off
 *   developerLogLevel: 2         // 0=debug, 1=log, 2=warn, 3=error (default warn)
 * }
 *
 * Log Level Behavior:
 * | Developer Mode | Effective Level | What's Visible        |
 * |----------------|-----------------|------------------------|
 * | OFF (default)  | 2 (warn)        | WARN, ERROR only       |
 * | ON             | User's choice   | Based on setting       |
 */

import { safeAsyncListener } from './listeners.js';

// Keep bound originals so `this` is correct and call sites are preserved
const ORIGINAL = {
  debug: (console.debug || console.log).bind(console),
  log: console.log.bind(console),
  info: console.info.bind(console),
  warn: console.warn.bind(console),
  error: console.error.bind(console)
};

// Single shared noop for filtered methods
function noop() {}

// Log levels: debug=0, log=1, info=1, warn=2, error=3
const LEVELS = { debug: 0, log: 1, info: 1, warn: 2, error: 3 };

/** Kept in memory by Chrome until it is closed, so that they survive the end of the service worker */
const RECORDING_KEY = 'recordedLogs';
const MAX_RECORDED = 500;
const MAX_MESSAGE_LENGTH = 2000;

// State
let effectiveLevel = 2; // Default to warn (conservative)
let isFiltering = false; // Until the settings are loaded, everything is shown
let recording = null; // [{ type, timestamp, message, source }], or null if this surface does not record
let recordingLoaded = null; // Promise, if the recording is kept
let saveTimer = null;

/**
 * Apply log level by swapping console method references
 * Methods below threshold become noop, others are restored to original
 */
function applyLogLevel() {
  for (const [type, level] of Object.entries(LEVELS)) {
    const show = !isFiltering || level >= effectiveLevel ? ORIGINAL[type] : noop;
    console[type] = recording ? (...args) => { record(type, args); show(...args); } : show;
  }
}

function record(type, args) {
  recording.push({
    type,
    timestamp: new Date().toISOString(),
    message: args.map(describe).join(' ').slice(0, MAX_MESSAGE_LENGTH),
    source: getCaller()
  });
  if (recording.length > MAX_RECORDED) recording.shift();
  scheduleSave();
}

function describe(value) {
  if (value instanceof Error) return value.stack || String(value); // JSON has nothing of an error
  if (typeof value !== 'object' || value === null) return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Where the message comes from, such as "services/execution/SnoozeService.js:164" */
function getCaller() {
  const [, , , , line = ''] = (new Error().stack ?? '').split('\n'); // Error, here, record, wrapper, caller
  return line.match(/([^/]+(?:\/[^/:]+)*:\d+):\d+\)?$/)?.[1].replace(/^[a-p]{32}\//, '') ?? '';
}

/** Stores the recording soon. Further messages do not put it off */
function scheduleSave() {
  if (!recordingLoaded) return;
  saveTimer ??= setTimeout(async () => {
    await recordingLoaded;
    saveTimer = null;
    await chrome.storage.session.set({ [RECORDING_KEY]: recording }).catch(() => {}); // Reporting it would record it
  }, 1000);
}

/**
 * Load settings from storage and update effectiveLevel
 */
async function loadSettings() {
  try {
    const { developerMode, developerLogLevel } = await chrome.storage.local.get([
      'developerMode',
      'developerLogLevel'
    ]);
    // If dev mode off, force warn level; otherwise use saved level
    effectiveLevel = developerMode ? (developerLogLevel ?? 2) : 2;
  } catch {
    effectiveLevel = 2; // Default to warn on error
  }
  isFiltering = true;
  applyLogLevel();
}

/**
 * Set up listener for storage changes
 */
function listenForChanges() {
  chrome.storage.onChanged.addListener(safeAsyncListener(async (changes, area) => {
    if (area === 'local') {
      if (changes.developerMode || changes.developerLogLevel) {
        await loadSettings();
      }
    }
  }));
}

// Initialization guard
let initialized = false;

/**
 * Initialize console log level filtering - call this once per surface
 *
 * @example
 * import { initConsoleCapture } from './services/utils/console-capture.js';
 * await initConsoleCapture();
 */
export async function initConsoleCapture() {
  if (initialized) return;
  initialized = true;

  await loadSettings();
  listenForChanges();
}

/**
 * Starts recording what this surface writes to the console. Call it before anything is written.
 *
 * @param {Object} [options]
 * @param {boolean} [options.keep=false] - Keep the recording when the surface ends, and continue it
 *   at the next start. For the service worker, which Chrome stops after half a minute
 */
export function startRecording({ keep = false } = {}) {
  recording ??= [];
  if (keep) {
    recordingLoaded ??= chrome.storage.session.get(RECORDING_KEY)
      .then(({ [RECORDING_KEY]: earlier = [] }) => recording.unshift(...earlier))
      .then(() => recording.splice(0, recording.length - MAX_RECORDED))
      .catch(() => {});
  }
  applyLogLevel();
}

/**
 * What this surface has written to the console, oldest first
 * @returns {Promise<Array<{type: string, timestamp: string, message: string, source: string}>>}
 */
export async function getRecordedLogs() {
  await recordingLoaded;
  return [...recording ?? []];
}

/** Forgets the recording. What is stored of it has to be deleted by the caller */
export function clearRecordedLogs() {
  clearTimeout(saveTimer);
  saveTimer = null;
  recording?.splice(0);
}

/**
 * Get current effective log level
 * @returns {number} Current effective level (0=debug, 1=log/info, 2=warn, 3=error)
 */
export function getEffectiveLevel() {
  return effectiveLevel;
}

/**
 * Check if initialized
 * @returns {boolean} True if initialized
 */
export function isInitialized() {
  return initialized;
}

/**
 * Reset for testing purposes only
 * @private
 */
export function _resetForTesting() {
  clearRecordedLogs();
  initialized = false;
  isFiltering = false;
  recording = null;
  recordingLoaded = null;
  effectiveLevel = 2;
  // Restore original console methods
  console.debug = ORIGINAL.debug;
  console.log = ORIGINAL.log;
  console.info = ORIGINAL.info;
  console.warn = ORIGINAL.warn;
  console.error = ORIGINAL.error;
}

/**
 * Set effective level directly (for testing only)
 * @private
 */
export function _setEffectiveLevelForTesting(level) {
  effectiveLevel = level;
  isFiltering = true;
  applyLogLevel();
}

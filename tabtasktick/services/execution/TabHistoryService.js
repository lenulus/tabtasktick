/**
 * @file TabHistoryService - Remembers for 30 days when tabs were opened and closed
 *
 * @description
 * For "opened today" and the chart on the overview. Closing a window or opening a collection makes Chrome
 * report many tabs at the same moment. They are stored together, one write after the other: if each tab
 * read and wrote the list for itself, they would overwrite each other, and 20 tabs would count as one.
 *
 * It counts what was opened and closed while Chrome was running, not its start and its end: tabs that it
 * restores are not opened today, and tabs that are open when it is quit are not closed.
 *
 * @module services/execution/TabHistoryService
 *
 * @architecture
 * - Layer: Execution Service
 * - Dependencies: serialQueue, chrome.storage.local, chrome.windows
 * - Used By: background
 * - Storage: `tabHistory` as [{ action, timestamp }], oldest first
 */

import { createSerialQueue } from '../utils/serialQueue.js';

const STORAGE_KEY = 'tabHistory';
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const inTurn = createSerialQueue();
let waiting = []; // Entries that are not stored yet

/**
 * Adds something that was done to a tab.
 *
 * @param {'opened'|'closed'|'snoozed'|'grouped'} action
 * @returns {Promise<void>} Resolves when it is stored
 */
export function addToHistory(action) {
  waiting.push({ action, timestamp: Date.now() });
  return inTurn(async () => {
    if (waiting.length === 0) return; // Stored together with an earlier one
    const entries = waiting;
    waiting = [];
    const { [STORAGE_KEY]: history = [] } = await chrome.storage.local.get(STORAGE_KEY);
    const oldest = Date.now() - MAX_AGE_MS;
    await chrome.storage.local.set({ [STORAGE_KEY]: [...history.filter(entry => entry.timestamp > oldest), ...entries] });
  });
}

/**
 * Notes that a tab was opened, unless Chrome has restored it.
 *
 * @param {Object} tab - As chrome.tabs.onCreated reports it. Only then can a restored tab be told from
 *   others: its page is not loaded and is not loading either
 * @returns {Promise<void>}
 */
export async function addOpenedTab(tab) {
  if (tab.status !== 'unloaded') await addToHistory('opened');
}

/**
 * Notes that a tab was closed, unless it was in the last window: then Chrome is being quit.
 *
 * @param {{windowId: number, isWindowClosing: boolean}} removeInfo - As chrome.tabs.onRemoved reports it
 * @returns {Promise<void>}
 */
export async function addClosedTab({ windowId, isWindowClosing }) {
  const isLastWindow = isWindowClosing && (await chrome.windows.getAll()).every(({ id }) => id === windowId);
  if (!isLastWindow) await addToHistory('closed');
}

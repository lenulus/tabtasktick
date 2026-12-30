/**
 * @file TabService - Tab lifecycle management
 *
 * @description
 * TabService handles creation, updating, deletion, and retrieval of tabs
 * within folders in TabTaskTick. Tabs represent web resources (pages) that
 * can be active (open in Chrome) or saved (stored in IndexedDB).
 *
 * This service enforces business logic around tab management:
 * - Creating tabs with proper validation
 * - Updating tabs while preserving immutable fields (id, folderId)
 * - Retrieving tabs sorted by position
 * - Cascade deletion via storage utilities
 *
 * Business Rules:
 * - url: Required, non-empty string
 * - title: Required, non-empty string
 * - folderId: Required, must reference existing folder (FK)
 * - position: Required, 0-indexed ordering within folder
 * - note: Optional, max 255 characters
 * - isPinned: Optional, defaults to false
 * - tabId: Optional, Chrome runtime ID (ephemeral)
 * - favicon, lastAccess: Optional metadata
 *
 * Dual ID System:
 * - id: Storage ID (persistent, UUID, survives window close/restore)
 * - tabId: Chrome tab ID (ephemeral, only valid when collection is active)
 *
 * @module services/execution/TabService
 *
 * @architecture
 * - Layer: Execution Service
 * - Dependencies: storage-queries.js (CRUD utilities), collectionWindow (addresses of open tabs)
 * - Used By: CaptureWindowService, RestoreCollectionService, UI surfaces
 * - Storage: IndexedDB (via storage-queries.js)
 *
 * @example
 * // Create new tab in folder
 * import * as TabService from './services/execution/TabService.js';
 *
 * const tab = await TabService.createTab({
 *   collectionId: 'collection_123',
 *   folderId: 'folder_123',
 *   url: 'https://oauth.net/2/',
 *   title: 'OAuth 2.0',
 *   favicon: 'data:image/png;base64,...',
 *   note: 'Main spec',
 *   position: 0,
 *   isPinned: false
 * });
 *
 * @example
 * // Update tab note and position
 * const updated = await TabService.updateTab('tab_123', {
 *   note: 'Updated note',
 *   position: 5
 * });
 *
 * @example
 * // Map Chrome tab ID (on window restore)
 * const mapped = await TabService.updateTab('tab_123', {
 *   tabId: 567 // Chrome-assigned ID
 * });
 *
 * @example
 * // Get all tabs in folder (sorted by position)
 * const tabs = await TabService.getTabsByFolder('folder_123');
 */

import {
  getTab,
  getAllTabs,
  findTabByRuntimeId,
  getTabsByFolder as getTabsByFolderStorage,
  saveTab,
  deleteTab as deleteTabStorage
} from '../utils/storage-queries.js';
import { getSavableUrl } from '../utils/collectionWindow.js';

/**
 * Maximum note length (characters)
 * @constant
 */
export const MAX_NOTE_LENGTH = 255;

/**
 * Creates a new tab within a folder.
 *
 * Generates unique storage ID and validates required fields. Tabs represent
 * web resources within a folder.
 *
 * Required fields:
 * - url: Full URL (non-empty)
 * - title: Page title (non-empty)
 * - folderId: Parent folder ID (FK)
 * - position: Order within folder (0-indexed)
 *
 * Optional fields:
 * - favicon: Data URI or URL for favicon
 * - note: User note (max 255 chars)
 * - isPinned: Pin status (default: false)
 * - lastAccess: Last access timestamp
 * - tabId: Chrome tab ID when active (ephemeral)
 *
 * @param {Object} params - Tab parameters
 * @param {string} params.folderId - Parent folder ID (FK, required)
 * @param {string} params.url - Full URL (required, non-empty)
 * @param {string} params.title - Page title (required, non-empty)
 * @param {number} params.position - Order within folder (required, 0-indexed)
 * @param {string} [params.favicon] - Favicon data URI or URL
 * @param {string} [params.note] - User note (max 255 chars)
 * @param {boolean} [params.isPinned] - Pin status (default: false)
 * @param {number} [params.lastAccess] - Last access timestamp
 * @param {number} [params.tabId] - Chrome tab ID (ephemeral)
 *
 * @returns {Promise<Object>} Created tab object
 * @returns {string} return.id - Generated storage ID (UUID)
 * @returns {string} return.folderId - Parent folder ID
 * @returns {string} return.url - Full URL
 * @returns {string} return.title - Page title
 * @returns {number} return.position - Position within folder
 * @returns {boolean} return.isPinned - Pin status
 *
 * @throws {Error} If url is missing or empty
 * @throws {Error} If title is missing or empty
 * @throws {Error} If folderId is missing
 * @throws {Error} If position is missing
 * @throws {Error} If note exceeds 255 characters
 * @throws {Error} If storage operation fails
 *
 * @example
 * // Create tab
 * const tab = await createTab({
 *   collectionId: 'collection_123',
 *   folderId: 'folder_123',
 *   url: 'https://example.com',
 *   title: 'Example',
 *   position: 0
 * });
 *
 * @example
 * // Create tab with metadata
 * const richTab = await createTab({
 *   collectionId: 'collection_123',
 *   folderId: 'folder_123',
 *   url: 'https://oauth.net/2/',
 *   title: 'OAuth 2.0',
 *   favicon: 'data:image/png;base64,...',
 *   note: 'Section 4.1 for auth code flow',
 *   position: 0,
 *   isPinned: true
 * });
 */
export async function createTab(params) {
  const tab = buildTab(params);

  // Save to IndexedDB
  await saveTab(tab);

  return tab;
}

/**
 * Builds the record of a new tab without storing it
 *
 * @param {Object} params - As for createTab
 * @returns {Object} Tab record
 * @throws {Error} If a required field is missing or the note is too long
 */
export function buildTab(params) {
  // Validation
  if (!params.collectionId || params.collectionId.trim() === '') {
    throw new Error('Collection ID is required');
  }

  if (!params.url || params.url.trim() === '') {
    throw new Error('Tab URL is required');
  }

  if (!params.title || params.title.trim() === '') {
    throw new Error('Tab title is required');
  }

  // Note: folderId can be null for ungrouped tabs, so we don't validate it here

  if (params.position === undefined || params.position === null) {
    throw new Error('Tab position is required');
  }

  if (params.note && params.note.length > MAX_NOTE_LENGTH) {
    throw new Error(`Note must be ${MAX_NOTE_LENGTH} characters or less`);
  }

  return {
    id: crypto.randomUUID(),
    collectionId: params.collectionId, // Link tab to collection (required for ungrouped tabs)
    folderId: params.folderId, // Can be null for ungrouped tabs
    url: params.url,
    title: params.title,
    position: params.position,
    isPinned: params.isPinned !== undefined ? params.isPinned : false,
    // Optional fields (only include if provided)
    ...(params.favicon !== undefined && { favicon: params.favicon }),
    ...(params.note !== undefined && { note: params.note }),
    ...(params.lastAccess !== undefined && { lastAccess: params.lastAccess }),
    ...(params.tabId !== undefined && { tabId: params.tabId })
  };
}

/**
 * Updates an existing tab with new values.
 *
 * Merges provided updates with existing tab data while preserving:
 * - id (immutable storage ID)
 * - folderId (immutable FK)
 *
 * Validation:
 * - Tab must exist
 * - url cannot be empty string
 * - title cannot be empty string
 * - note cannot exceed 255 characters
 *
 * Special handling:
 * - tabId can be set (window restore) or cleared (window close)
 *
 * @param {string} id - Tab storage ID
 * @param {Object} updates - Fields to update
 * @param {string} [updates.url] - New URL
 * @param {string} [updates.title] - New title
 * @param {string} [updates.favicon] - New favicon
 * @param {string} [updates.note] - New note (max 255 chars)
 * @param {number} [updates.position] - New position
 * @param {boolean} [updates.isPinned] - New pin status
 * @param {number} [updates.lastAccess] - New last access timestamp
 * @param {number|null} [updates.tabId] - New Chrome tab ID (or null to clear)
 *
 * @returns {Promise<Object>} Updated tab object
 *
 * @throws {Error} If tab not found
 * @throws {Error} If url is empty string
 * @throws {Error} If title is empty string
 * @throws {Error} If note exceeds 255 characters
 * @throws {Error} If storage operation fails
 *
 * @example
 * // Update note and position
 * const updated = await updateTab('tab_123', {
 *   note: 'Updated note',
 *   position: 5
 * });
 *
 * @example
 * // Map Chrome tab ID (window restore)
 * const mapped = await updateTab('tab_123', {
 *   tabId: 567
 * });
 *
 * @example
 * // Clear Chrome tab ID (window close)
 * const cleared = await updateTab('tab_123', {
 *   tabId: null
 * });
 */
export async function updateTab(id, updates) {
  // Get existing tab
  const existing = await getTab(id);
  if (!existing) {
    throw new Error(`Tab not found: ${id}`);
  }

  // Validate updates
  if (updates.url !== undefined && updates.url.trim() === '') {
    throw new Error('Tab URL cannot be empty');
  }

  if (updates.title !== undefined && updates.title.trim() === '') {
    throw new Error('Tab title cannot be empty');
  }

  if (updates.note !== undefined && updates.note.length > MAX_NOTE_LENGTH) {
    throw new Error(`Note must be ${MAX_NOTE_LENGTH} characters or less`);
  }

  // Merge updates with existing, preserving immutable fields
  const updated = {
    ...existing,
    ...updates,
    // Preserve immutable fields
    id: existing.id,
    folderId: existing.folderId // FK is immutable
  };

  // Save updated tab
  await saveTab(updated);

  return updated;
}

/**
 * Finds the saved tab that holds the note of an open tab.
 *
 * If the open tab does not belong to a collection, its page can still be saved in one, for example
 * by "Add to Collection". Of several copies, the one with a note comes first.
 *
 * @param {number} chromeTabId - Chrome tab ID
 * @returns {Promise<Object|null>} Saved tab, or null if the page is in no collection
 */
export async function findSavedTab(chromeTabId) {
  const chromeTab = await chrome.tabs.get(chromeTabId).catch(() => null); // May be closed by now
  const saved = await findTabByRuntimeId(chromeTabId, chromeTab?.windowId);
  if (saved || !chromeTab) return saved;

  const url = getSavableUrl(chromeTab);
  const copies = (await getAllTabs()).filter(tab => tab.url === url);
  return copies.find(tab => tab.note) ?? copies[0] ?? null;
}

/**
 * Deletes a tab.
 *
 * Deletes tab from storage. Tabs are leaf nodes, so no cascade delete needed.
 * This is a thin wrapper for consistency with service pattern.
 *
 * Note: If tab is referenced by tasks (task.tabIds), those references should
 * be handled by TaskService (not automatic cascade).
 *
 * @param {string} id - Tab storage ID to delete
 *
 * @returns {Promise<void>}
 *
 * @throws {Error} If storage operation fails
 *
 * @example
 * // Delete tab
 * await deleteTab('tab_123');
 */
export async function deleteTab(id) {
  await deleteTabStorage(id);
}

/**
 * Gets all tabs for a folder, sorted by position.
 *
 * Returns tabs in display order (position ascending).
 *
 * @param {string} folderId - Folder ID
 *
 * @returns {Promise<Array>} Array of tab objects sorted by position
 *
 * @throws {Error} If storage operation fails
 *
 * @example
 * // Get tabs for folder
 * const tabs = await getTabsByFolder('folder_123');
 * // Returns: [{ position: 0, ... }, { position: 1, ... }, ...]
 */
export async function getTabsByFolder(folderId) {
  const tabs = await getTabsByFolderStorage(folderId);

  // Sort by position (ascending)
  return tabs.sort((a, b) => a.position - b.position);
}

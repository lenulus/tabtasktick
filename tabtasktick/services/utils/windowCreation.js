/**
 * @file windowCreation - Shared window creation utilities
 *
 * @description
 * Provides battle-tested window creation logic (137+ lines) extracted from
 * ExportImportService for reuse across the codebase. Handles complex edge
 * cases like system tab filtering, tab group recreation, batch processing,
 * and Chrome API rate limiting.
 *
 * This utility is designed to work with both:
 * - TabMaster Pro (ExportImportService export/import format)
 * - TabTaskTick (normalized collection/folder/tab model)
 *
 * Key Features:
 * - Window creation with state preservation (normal, maximized, minimized)
 * - System tab filtering (chrome://, about:, etc.), optional per caller
 * - Batch tab creation (10 tabs per batch with 100ms delay)
 * - Tab group recreation with colors/titles/collapsed state (one group per key)
 * - Default "New Tab" cleanup
 * - Per-tab failure reporting, so callers never discard a tab that did not open
 *
 * @module services/utils/windowCreation
 *
 * @architecture
 * - Layer: Utility (pure orchestration logic)
 * - Dependencies: chrome.windows, chrome.tabs, chrome.tabGroups
 * - Used By: ExportImportService, RestoreCollectionService, WindowService (snoozed windows),
 *   SnoozeService, ClosedTabsService (single tabs)
 * - Storage: None (callers record the created tabs and groups from the result)
 *
 * @example
 * // Create window with tabs and groups
 * import { createWindowWithTabsAndGroups } from './services/utils/windowCreation.js';
 *
 * const result = await createWindowWithTabsAndGroups({
 *   tabs: [
 *     { url: 'https://example.com', pinned: false, groupKey: 'work', groupInfo: { name: 'Work', color: 'blue' } },
 *     { url: 'https://github.com', pinned: false, groupKey: 'work', groupInfo: { name: 'Work', color: 'blue' } }
 *   ],
 *   createNewWindow: true,
 *   focused: true
 * });
 *
 * console.log(`Created window ${result.windowId} with ${result.stats.tabsCreated} tabs`);
 */

/**
 * System URL prefixes that cannot be created as tabs
 * @constant
 */
const SYSTEM_URL_PREFIXES = [
  'chrome://',
  'chrome-extension://',
  'edge://',
  'about:',
  'view-source:'
];

/**
 * Batch size for tab creation (rate limiting)
 * @constant
 */
const TAB_CREATION_BATCH_SIZE = 10;

/**
 * Delay between batches (milliseconds)
 * @constant
 */
const BATCH_DELAY_MS = 100;

/**
 * Window states applied after creation. Anything else is left as 'normal'.
 * @constant
 */
const APPLIED_WINDOW_STATES = ['maximized', 'minimized', 'fullscreen'];

/**
 * Creates a browser window and then applies its state.
 *
 * Chrome rejects several state/focus combinations at creation time with "Invalid
 * value for state" (maximized or fullscreen while unfocused, minimized while
 * focused). Creating the window as 'normal' and updating it afterwards works for
 * every combination, so all window restoration goes through this function.
 *
 * A state that cannot be applied is logged, not thrown: the window itself is usable.
 *
 * @param {Object} [options={}] - Window options
 * @param {boolean} [options.focused=true] - Focus the new window
 * @param {string} [options.windowState='normal'] - 'normal', 'maximized', 'minimized' or 'fullscreen'
 * @param {string} [options.url] - URL for the first tab (Chrome's New Tab page if omitted)
 * @returns {Promise<chrome.windows.Window>} The created window
 * @throws {Error} If Chrome cannot create the window
 *
 * @example
 * const win = await createBrowserWindow({ focused: false, windowState: 'maximized' });
 */
export async function createBrowserWindow({ focused = true, windowState = 'normal', url } = {}) {
  const createData = { focused, state: 'normal' };
  if (url) createData.url = url;

  const newWindow = await chrome.windows.create(createData);

  if (APPLIED_WINDOW_STATES.includes(windowState)) {
    try {
      await chrome.windows.update(newWindow.id, { state: windowState });
    } catch (error) {
      console.warn(`Could not set window ${newWindow.id} to ${windowState}:`, error);
    }
  }

  return newWindow;
}

/**
 * Creates a browser window with tabs and tab groups.
 *
 * This is the shared window creation logic extracted from ExportImportService.
 * It handles all the edge cases of window/tab creation:
 * - Filtering system tabs that can't be created
 * - Creating window or using existing window
 * - Removing default "New Tab" tabs
 * - Creating tabs in batches to avoid Chrome API rate limits
 * - Creating and assigning tab groups with proper metadata
 *
 * Tab Data Format:
 * Each tab object should have:
 * - url: string (required) - Tab URL
 * - pinned: boolean (optional) - Whether tab is pinned
 * - groupKey: string (optional) - Unique key for tab group (e.g., folder ID, group name)
 * - groupInfo: object (optional) - Group metadata if this tab belongs to a group
 *   - name: string - Group name/title
 *   - color: string - Chrome tab group color
 *   - collapsed: boolean - Whether group is collapsed
 *   - position: number - Group position in window
 * - metadata: any (optional) - Returned with the created tab, to tell which one it is
 *
 * Options:
 * - createNewWindow: true = create new window, false = use windowId
 * - windowId: Chrome window ID (required if createNewWindow=false)
 * - focused: Whether new window should be focused
 * - windowState: Window state ('normal', 'maximized', 'minimized')
 * - includeSystemTabs: Try to open chrome://, about: etc. instead of skipping them
 *
 * @param {Object} options - Window creation options
 * @param {Object[]} options.tabs - Array of tab data objects
 * @param {boolean} [options.createNewWindow=true] - Create new window vs use existing
 * @param {number} [options.windowId] - Target window ID (required if createNewWindow=false)
 * @param {boolean} [options.focused=true] - Focus new window
 * @param {string} [options.windowState='normal'] - Window state
 * @param {boolean} [options.includeSystemTabs=false] - Open system URLs instead of skipping them.
 *   Use when the tabs came from this browser (snoozed windows), not from a file.
 *
 * @returns {Promise<Object>} Creation result
 * @returns {number} return.windowId - Chrome window ID
 * @returns {Object[]} return.tabs - Created tabs with Chrome tab IDs
 * @returns {Object[]} return.failedTabs - Tabs Chrome refused to open ({ url, metadata, error })
 * @returns {Map<string,number>} return.groups - Map of groupKey -> Chrome group ID
 * @returns {Object} return.stats - Creation statistics
 * @returns {number} return.stats.tabsCreated - Tabs created count
 * @returns {number} return.stats.tabsSkipped - System tabs skipped count
 * @returns {number} return.stats.tabsFailed - Tabs that could not be opened
 * @returns {number} return.stats.groupsCreated - Tab groups created count
 * @returns {string[]} return.stats.warnings - Warning messages
 *
 * @throws {Error} If tabs array is empty
 * @throws {Error} If windowId required but not provided
 * @throws {Error} If no restorable tabs (all are system tabs)
 * @throws {Error} If the window cannot be created, or none of the tabs could be opened
 *   (a window created by this call is closed again first)
 *
 * @example
 * // Create new window with tabs and groups
 * const result = await createWindowWithTabsAndGroups({
 *   tabs: [
 *     { url: 'https://example.com', groupKey: 'work', groupInfo: { name: 'Work', color: 'blue' } }
 *   ],
 *   createNewWindow: true
 * });
 *
 * @example
 * // Restore in existing window and see which tab is which
 * const result = await createWindowWithTabsAndGroups({
 *   tabs: [{ url: 'https://example.com', metadata: { id: 'saved_1' } }],
 *   createNewWindow: false,
 *   windowId: 123
 * });
 * console.log(result.tabs[0].metadata.id, result.tabs[0].chromeTabId);
 */
export async function createWindowWithTabsAndGroups(options) {
  // Validation
  const {
    tabs,
    createNewWindow = true,
    windowId,
    focused = true,
    windowState = 'normal',
    includeSystemTabs = false
  } = options;

  if (!tabs || tabs.length === 0) {
    throw new Error('Tabs array is required and cannot be empty');
  }

  if (!createNewWindow && !windowId) {
    throw new Error('windowId is required when createNewWindow=false');
  }

  const warnings = [];
  let targetWindowId = windowId;

  // Step 1: Filter system tabs
  const restorableTabs = [];
  let skippedCount = 0;

  for (const tab of tabs) {
    if (!includeSystemTabs && isSystemTab(tab.url)) {
      skippedCount++;
      warnings.push(`Skipped system tab: ${tab.url}`);
      continue;
    }
    restorableTabs.push(tab);
  }

  if (restorableTabs.length === 0) {
    throw new Error('No restorable tabs (all are system tabs)');
  }

  // Step 2: Create window if requested
  let defaultTabIds = []; // Track default tabs to remove after creating real tabs
  if (createNewWindow) {
    const newWindow = await createBrowserWindow({
      focused,
      windowState,
      url: 'about:blank' // Create with blank tab first
    });
    targetWindowId = newWindow.id;

    // Save default tab IDs to remove later (after creating real tabs)
    // This avoids closing the window by removing all tabs
    const defaultTabs = await chrome.tabs.query({ windowId: targetWindowId });
    defaultTabIds = defaultTabs.map(t => t.id);
  } else {
    // Verify window exists if using existing window
    try {
      await chrome.windows.get(targetWindowId);
    } catch (error) {
      throw new Error(`Window ${targetWindowId} does not exist. Cannot create tabs in non-existent window.`);
    }
    // No default tabs to remove when using existing window
  }

  // Step 3: Sort all tabs by position (preserves window order regardless of grouping)
  const sortedTabs = restorableTabs.slice().sort((a, b) => {
    const posA = a.metadata?.position ?? 999;
    const posB = b.metadata?.position ?? 999;
    return posA - posB;
  });

  // Step 4: Create tabs in position order, in parallel batches
  const createdTabs = [];
  const failedTabs = [];

  for (let i = 0; i < sortedTabs.length; i += TAB_CREATION_BATCH_SIZE) {
    const batch = sortedTabs.slice(i, i + TAB_CREATION_BATCH_SIZE);

    const outcomes = await Promise.all(batch.map(async (tabData) => {
      try {
        const chromeTab = await chrome.tabs.create({
          windowId: targetWindowId,
          url: tabData.url || 'about:blank',
          pinned: tabData.pinned || false,
          active: false
        });
        return { tabData, chromeTab };
      } catch (error) {
        return { tabData, error };
      }
    }));

    for (const { tabData, chromeTab, error } of outcomes) {
      if (error) {
        failedTabs.push({ url: tabData.url, metadata: tabData.metadata, error: error.message });
        warnings.push(`Failed to create tab ${tabData.url}: ${error.message}`);
      } else {
        createdTabs.push({
          chromeTabId: chromeTab.id,
          url: tabData.url,
          groupId: null,
          groupKey: tabData.groupKey,
          groupInfo: tabData.groupInfo,
          metadata: tabData.metadata
        });
      }
    }

    // Rate limiting: delay between batches
    if (i + TAB_CREATION_BATCH_SIZE < sortedTabs.length) {
      await new Promise(resolve => setTimeout(resolve, BATCH_DELAY_MS));
    }
  }

  if (createdTabs.length === 0) {
    if (createNewWindow) {
      await chrome.windows.remove(targetWindowId).catch(error => {
        console.warn(`Could not close empty window ${targetWindowId}:`, error);
      });
    }
    throw new Error(`None of the tabs could be opened: ${failedTabs[0].error}`);
  }

  // Step 5: Create each tab group once, now that all of its tabs exist.
  // Grouping while tabs are still being created in parallel splits the group.
  const groupKeyToGroupId = new Map();
  const tabsByGroupKey = new Map();

  for (const tab of createdTabs) {
    if (!tab.groupKey || !tab.groupInfo) continue;
    if (!tabsByGroupKey.has(tab.groupKey)) tabsByGroupKey.set(tab.groupKey, []);
    tabsByGroupKey.get(tab.groupKey).push(tab);
  }

  for (const [groupKey, groupTabs] of tabsByGroupKey) {
    const { groupInfo } = groupTabs[0];
    try {
      const groupId = await chrome.tabs.group({
        tabIds: groupTabs.map(tab => tab.chromeTabId),
        createProperties: { windowId: targetWindowId }
      });
      groupKeyToGroupId.set(groupKey, groupId);
      groupTabs.forEach(tab => { tab.groupId = groupId; });

      await chrome.tabGroups.update(groupId, {
        title: groupInfo.name || '',
        color: groupInfo.color || 'grey',
        collapsed: groupInfo.collapsed || false
      });
    } catch (error) {
      warnings.push(`Failed to restore group "${groupInfo.name || ''}": ${error.message}`);
    }
  }

  // Step 6: Remove default blank tabs (now that we have real tabs)
  for (const tabId of defaultTabIds) {
    try {
      await chrome.tabs.remove(tabId);
    } catch (error) {
      // Ignore errors removing default tabs (they may have been auto-closed)
    }
  }

  // Step 7: Return result
  return {
    windowId: targetWindowId,
    tabs: createdTabs.map(({ chromeTabId, url, groupId, metadata }) => ({ chromeTabId, url, groupId, metadata })),
    failedTabs,
    groups: groupKeyToGroupId,
    stats: {
      tabsCreated: createdTabs.length,
      tabsSkipped: skippedCount,
      tabsFailed: failedTabs.length,
      groupsCreated: groupKeyToGroupId.size,
      warnings
    }
  };
}

/**
 * Opens tabs in a window that is open, each where it was: beside the tab that came before it, and in
 * its group. The tabs that are in the window stay as they are.
 *
 * @param {Object} options
 * @param {number} options.windowId
 * @param {Object[]} options.tabs - All tabs that the window had, in their order, in the form that
 *   createWindowWithTabsAndGroups takes. Those with an `openTabId` are open already. `groupInfo.groupId`
 *   is the ID that the group had
 * @returns {Promise<{windowId: number, stats: Object}>} As createWindowWithTabsAndGroups returns them
 *
 * @example
 * await openTabsInPlace({
 *   windowId: 123,
 *   tabs: [{ url: 'https://a.com', openTabId: 7 }, { url: 'https://b.com' }] // Opens b.com beside tab 7
 * });
 */
export async function openTabsInPlace({ windowId, tabs }) {
  const isInWindow = new Set((await chrome.tabs.query({ windowId })).map(tab => tab.id));
  const placed = tabs.map(tab => ({ ...tab, openTabId: isInWindow.has(tab.openTabId) ? tab.openTabId : null, isToOpen: !tab.openTabId }));
  const groupIds = await findOpenGroups(windowId, placed);
  const stats = { tabsCreated: 0, tabsSkipped: 0, tabsFailed: 0, groupsCreated: 0, warnings: [] };

  for (const [position, tab] of placed.entries()) {
    if (!tab.isToOpen) continue;
    const { url, pinned = false, groupKey, groupInfo } = tab;
    try {
      const index = await findIndex(placed, position);
      const { id } = await chrome.tabs.create({ windowId, url, pinned, active: false, ...(index !== null && { index }) });
      tab.openTabId = id;
      stats.tabsCreated++;

      const group = groupKey && groupInfo && !pinned
        ? { title: groupInfo.name, color: groupInfo.color, collapsed: groupInfo.collapsed }
        : null;
      const groupId = await putIntoGroup(id, group, groupIds.get(groupKey));
      if (groupId !== null && !groupIds.has(groupKey)) {
        groupIds.set(groupKey, groupId); // The next ones belong into it as well
        stats.groupsCreated++;
      }
    } catch (error) {
      stats.tabsFailed++;
      stats.warnings.push(`Failed to create tab ${url}: ${error.message}`);
    }
  }
  return { windowId, stats };
}

/** Where a tab belongs: behind the nearest one before it that is open, or else before the next one */
async function findIndex(tabs, position) {
  const isOpen = tab => tab.openTabId !== null;
  const before = tabs.slice(0, position).findLast(isOpen);
  if (before) return (await chrome.tabs.get(before.openTabId)).index + 1;
  const after = tabs.slice(position).find(isOpen);
  return after ? (await chrome.tabs.get(after.openTabId)).index : null;
}

/**
 * Finds the groups of these tabs in the window: by ID, by title, or where most of their other tabs are
 *
 * @returns {Promise<Map<string, number>>} groupKey -> ID, without the groups that are not open
 */
async function findOpenGroups(windowId, tabs) {
  let openGroups = await chrome.tabGroups.query({ windowId });
  const openTabs = new Map((await chrome.tabs.query({ windowId })).map(tab => [tab.id, tab]));
  const found = new Map();

  const find = getGroup => {
    for (const { groupKey, groupInfo } of tabs) {
      if (!groupKey || !groupInfo || found.has(groupKey)) continue;
      const group = getGroup(groupInfo, groupKey);
      if (!group) continue;
      found.set(groupKey, group.id);
      openGroups = openGroups.filter(({ id }) => id !== group.id);
    }
  };
  find(({ groupId }) => openGroups.find(({ id }) => id === groupId));
  find(({ name }) => name && openGroups.find(({ title }) => title === name));
  find((groupInfo, groupKey) => {
    const countTabs = ({ id }) => tabs.filter(tab => tab.groupKey === groupKey && openTabs.get(tab.openTabId)?.groupId === id).length;
    const [best] = openGroups.map(group => ({ id: group.id, count: countTabs(group) })).sort((a, b) => b.count - a.count);
    return best?.count > 0 && best;
  });
  return found;
}

/**
 * Puts a tab into its group, or takes it out of one: Chrome adds a tab to the group between whose
 * tabs it is opened. A tab that is not in its group is better than none, so this never throws.
 *
 * @param {number} tabId
 * @param {{title: string, color: string, collapsed: boolean}|null} group
 * @param {number} [openGroupId] - The group, if it is open
 * @returns {Promise<number|null>} ID of the group
 */
export async function putIntoGroup(tabId, group, openGroupId) {
  try {
    if (!group) {
      const { groupId } = await chrome.tabs.get(tabId);
      if (groupId > -1) await chrome.tabs.ungroup(tabId);
      return null;
    }
    if (openGroupId) return await chrome.tabs.group({ tabIds: [tabId], groupId: openGroupId });

    const { windowId } = await chrome.tabs.get(tabId);
    const groupId = await chrome.tabs.group({ tabIds: [tabId], createProperties: { windowId } });
    const { title, color, collapsed } = group;
    await chrome.tabGroups.update(groupId, { title, color, collapsed });
    return groupId;
  } catch (error) {
    console.error('Could not put a tab into its group again:', error);
    return null;
  }
}

/**
 * Finds the open window in which a tab should be opened again.
 *
 * @param {number|null} [windowId] - Window in which it was, if that matters
 * @param {Object} [options]
 * @param {boolean} [options.orLastFocused=true] - If that window is gone, take the one that the user
 *   has used last. Never a private one: what is opened there is gone once it is closed
 * @returns {Promise<number|null>} Window ID, or null if a new window is needed
 */
export async function findOpenWindow(windowId, { orLastFocused = true } = {}) {
  if (windowId) {
    try {
      return (await chrome.windows.get(windowId)).id;
    } catch {
      // This window is gone
    }
  }
  if (!orLastFocused) return null;

  try {
    // Service workers can't use getCurrent. Skip popups and app windows, which can't hold tabs.
    const lastFocused = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
    if (!lastFocused.incognito) return lastFocused.id;
    const windows = await chrome.windows.getAll({ windowTypes: ['normal'] });
    return windows.find(window => !window.incognito)?.id ?? null;
  } catch {
    // Chrome is running without a window (common on macOS)
    return null;
  }
}

/**
 * Checks if a URL is a system URL that cannot be created.
 *
 * @param {string} url - URL to check
 * @returns {boolean} True if URL is a system URL
 */
export function isSystemTab(url) {
  if (!url) return false;
  return SYSTEM_URL_PREFIXES.some(prefix => url.startsWith(prefix));
}

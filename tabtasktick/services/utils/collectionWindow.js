/**
 * @file collectionWindow - What a browser window looks like as a saved collection
 *
 * @description
 * The single definition of how tabs and tab groups in a window map to the tabs and folders of a
 * collection. Saving a window and keeping a collection up to date are the same step: compare
 * what is saved (nothing, for a new collection) with the window, and list what has to change.
 *
 * Pure functions: they read no storage and call no Chrome API.
 *
 * @module services/utils/collectionWindow
 *
 * @architecture
 * - Layer: Utility (pure functions)
 * - Dependencies: windowCreation (which pages can be opened again)
 * - Used By: CaptureWindowService, ProgressiveSyncService, FolderService (colors)
 */

import { isSystemTab } from './windowCreation.js';

/**
 * Colors that Chrome has for tab groups, and so for folders
 * @constant
 */
export const FOLDER_COLORS = ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];

const UNNAMED_FOLDER = 'Untitled';

/**
 * Address under which a tab can be saved.
 *
 * A tab that has only just been opened has no address yet, only the one that it is loading.
 * Browser pages (chrome:// etc.) and blank tabs cannot be opened again, so they have none.
 *
 * @param {chrome.tabs.Tab} chromeTab - Open tab
 * @returns {string|null} Address, or null if the tab cannot be saved
 */
export function getSavableUrl(chromeTab) {
  return [chromeTab.url, chromeTab.pendingUrl].find(url => url && !isSystemTab(url)) ?? null;
}

/**
 * Lists the changes that make a saved collection match its window.
 *
 * Tabs:
 * - An open tab is matched with the saved tab that has its id. Otherwise with one that has the
 *   same address and whose own tab is gone: Chrome gives a tab a new id when it is suspended or
 *   reopened, and the saved tab holds the user's note.
 * - A saved tab whose tab is gone was closed or moved away, so it is deleted. If it was snoozed, it
 *   is kept without its tab, and is matched by its address when the tab comes back.
 * - A tab that comes from a collection brings the saved tab along that it had there.
 * - A saved tab that was never opened in this window (no tabId) is kept.
 * - A saved tab that now shows a browser page keeps the address it was saved with.
 *
 * Folders:
 * - A tab group is matched with the folder that has its id. Otherwise with the folder that holds
 *   most of its tabs and has no group of its own.
 * - A folder that has lost its group, and an empty copy of a folder that has one, is deleted.
 *   Tabs are never deleted with it. Other empty folders are kept: a tab may be about to be added.
 *
 * @param {Object} data
 * @param {string} data.collectionId - Collection that the tabs and folders belong to
 * @param {Object[]} data.folders - Saved folders
 * @param {Object[]} data.tabs - Saved tabs
 * @param {chrome.tabs.Tab[]} data.chromeTabs - All tabs of the window
 * @param {chrome.tabGroups.TabGroup[]} data.chromeGroups - All tab groups of the window
 * @param {Set<number>} [data.snoozedTabIds] - Ids that snoozed tabs had while they were open
 * @param {Map<number, Object>} [data.movedTabs] - Chrome tab id → saved tab that was deleted from a
 *   collection because its tab moved to another window
 * @returns {Object} Changes
 * @returns {Object[]} return.addedFolders - New folder records
 * @returns {Object[]} return.changedFolders - Folder records with new values
 * @returns {string[]} return.deletedFolderIds
 * @returns {Object[]} return.addedTabs - New tab records
 * @returns {Object[]} return.changedTabs - Tab records with new values
 * @returns {Object[]} return.deletedTabs - Records of saved tabs to delete
 * @returns {number} return.tabCount - Tabs that the collection has afterwards
 * @returns {number} return.folderCount - Folders that the collection has afterwards
 */
export function compareWithWindow({
  collectionId, folders, tabs, chromeTabs, chromeGroups, snoozedTabIds = new Set(), movedTabs = new Map()
}) {
  const savedTabFor = matchTabs(tabs, chromeTabs);
  const openTabs = chromeTabs.filter(chromeTab => savedTabFor.has(chromeTab.id) || getSavableUrl(chromeTab));
  const savedFolderFor = matchFolders(folders, chromeGroups, openTabs, savedTabFor);

  // Folders of the groups that hold at least one tab to save
  const addedFolders = [];
  const changedFolders = [];
  const folderIdFor = new Map();

  for (const group of chromeGroups) {
    const groupTabs = openTabs.filter(chromeTab => chromeTab.groupId === group.id);
    const saved = savedFolderFor.get(group.id);
    if (groupTabs.length === 0) continue;

    const folder = {
      ...(saved ?? { id: crypto.randomUUID() }),
      collectionId,
      name: group.title || saved?.name || UNNAMED_FOLDER,
      color: FOLDER_COLORS.includes(group.color) ? group.color : 'grey',
      collapsed: group.collapsed || false,
      position: Math.min(...groupTabs.map(chromeTab => chromeTab.index)),
      groupId: group.id
    };

    folderIdFor.set(group.id, folder.id);
    if (!saved) addedFolders.push(folder);
    else if (hasChanged(saved, folder)) changedFolders.push(folder);
  }

  // Tabs
  const addedTabs = [];
  const changedTabs = [];

  for (const chromeTab of openTabs) {
    const saved = savedTabFor.get(chromeTab.id);
    const moved = movedTabs.get(chromeTab.id);
    const tab = {
      ...(saved ?? moved ?? { id: crypto.randomUUID(), lastAccess: chromeTab.lastAccessed }),
      ...describePage(chromeTab, saved ?? moved),
      ...(moved && { note: saved?.note || moved.note }),
      collectionId,
      folderId: folderIdFor.get(chromeTab.groupId) ?? null,
      position: chromeTab.index,
      isPinned: chromeTab.pinned || false,
      tabId: chromeTab.id
    };

    if (!saved) addedTabs.push(tab);
    else if (hasChanged(saved, tab)) changedTabs.push(tab);
  }

  // What is left of the saved tabs and folders
  const openSavedTabs = new Set(savedTabFor.values());
  const withoutTab = tabs.filter(tab => !openSavedTabs.has(tab));
  const isKept = tab => !tab.tabId || snoozedTabIds.has(tab.tabId);
  const deletedTabs = withoutTab.filter(tab => !isKept(tab));
  const keptTabs = withoutTab.filter(isKept);
  changedTabs.push(...keptTabs.filter(tab => tab.tabId).map(tab => ({ ...tab, tabId: null })));

  const usedFolderIds = new Set([
    ...[...savedFolderFor.values()].map(folder => folder.id),
    ...keptTabs.map(tab => tab.folderId)
  ]);
  const hadTabs = new Set(tabs.map(tab => tab.folderId));
  const groupNames = new Set([...savedFolderFor.values()].map(folder => folder.name));
  const deletedFolderIds = folders
    .filter(folder => !usedFolderIds.has(folder.id))
    .filter(folder => folder.groupId || hadTabs.has(folder.id) || groupNames.has(folder.name))
    .map(folder => folder.id);

  return {
    addedFolders,
    changedFolders,
    deletedFolderIds,
    addedTabs,
    changedTabs,
    deletedTabs,
    tabCount: tabs.length + addedTabs.length - deletedTabs.length,
    folderCount: folders.length + addedFolders.length - deletedFolderIds.length
  };
}

/**
 * Finds the window in which Chrome has opened the tabs of a collection again after a restart. All
 * windows and tabs have new ids then, so they are recognized by their pages: most of those that
 * are saved have to be there, and hardly any others.
 *
 * @param {Object[]} tabs - Saved tabs
 * @param {chrome.tabs.Tab[]} chromeTabs - Open tabs that may be the ones, of any number of windows
 * @returns {{windowId: number, tabIds: Map<string, number>}|null} The window, and saved tab id →
 *   Chrome tab id
 */
export function findRestoredWindow(tabs, chromeTabs) {
  const savedTabs = tabs.map(tab => ({ ...tab, tabId: null }));
  const [best] = [...new Set(chromeTabs.map(chromeTab => chromeTab.windowId))]
    .map(windowId => {
      const openTabs = chromeTabs.filter(chromeTab => chromeTab.windowId === windowId && getSavableUrl(chromeTab));
      return { windowId, matches: matchTabs(savedTabs, openTabs), size: openTabs.length };
    })
    .filter(({ matches, size }) => matches.size > savedTabs.length / 2 && matches.size > size / 2)
    .sort((a, b) => b.matches.size - a.matches.size);

  return best
    ? { windowId: best.windowId, tabIds: new Map([...best.matches].map(([chromeTabId, saved]) => [saved.id, chromeTabId])) }
    : null;
}

/**
 * Address, title and favicon to save for a tab.
 */
function describePage(chromeTab, saved) {
  const url = getSavableUrl(chromeTab);
  const isSamePage = saved?.url === url;

  // While a page loads, Chrome shows a makeshift title and no favicon
  if (saved && (!url || (isSamePage && chromeTab.status === 'loading'))) return {};

  return {
    url,
    title: chromeTab.title || (isSamePage && saved.title) || url,
    favicon: chromeTab.favIconUrl || (isSamePage ? saved.favicon : undefined)
  };
}

/**
 * Finds the saved tab for each open tab.
 *
 * @returns {Map<number, Object>} Chrome tab id → saved tab
 */
function matchTabs(tabs, chromeTabs) {
  const matches = new Map();
  const free = new Set(tabs);

  const match = (keyOfSaved, keyOfOpen) => {
    const savedByKey = new Map();
    for (const tab of free) {
      const key = keyOfSaved(tab);
      savedByKey.set(key, [...(savedByKey.get(key) ?? []), tab]);
    }

    for (const chromeTab of chromeTabs) {
      const key = keyOfOpen(chromeTab);
      if (matches.has(chromeTab.id) || !key) continue;

      // If a page was saved twice, the copy with the note is the one to keep
      const candidates = (savedByKey.get(key) ?? []).filter(tab => free.has(tab));
      const saved = candidates.find(tab => tab.note) ?? candidates[0];
      if (!saved) continue;

      matches.set(chromeTab.id, saved);
      free.delete(saved);
    }
  };

  match(tab => tab.tabId, chromeTab => chromeTab.id);
  match(tab => tab.url, getSavableUrl);
  return matches;
}

/**
 * Finds the saved folder for each tab group that has one.
 *
 * @returns {Map<number, Object>} Chrome group id → saved folder
 */
function matchFolders(folders, chromeGroups, openTabs, savedTabFor) {
  const openGroupIds = new Set(chromeGroups.map(group => group.id));
  const withoutGroup = new Set(folders.filter(folder => !openGroupIds.has(folder.groupId)));
  const matches = new Map();

  for (const group of chromeGroups) {
    const tabsIn = folder => openTabs.filter(chromeTab =>
      chromeTab.groupId === group.id && savedTabFor.get(chromeTab.id)?.folderId === folder.id
    ).length;
    const fullestOf = candidates => candidates.sort((a, b) => tabsIn(b) - tabsIn(a))[0];

    const folder = fullestOf(folders.filter(f => f.groupId === group.id))
      ?? fullestOf([...withoutGroup].filter(f => tabsIn(f) > 0));
    if (!folder) continue;

    matches.set(group.id, folder);
    withoutGroup.delete(folder);
  }

  return matches;
}

function hasChanged(before, after) {
  return Object.keys(after).some(key => before[key] !== after[key]);
}

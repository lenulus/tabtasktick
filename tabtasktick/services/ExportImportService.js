/**
 * @file ExportImportService - Data export/import in multiple formats with session restoration
 *
 * @description
 * The ExportImportService handles all data export and import operations for TabMaster Pro,
 * supporting three output formats (JSON, CSV, Markdown) and providing complete session
 * restoration capabilities. It exports full snapshots including tabs, windows, groups, rules,
 * settings, snoozed tabs, statistics, collections, and tasks, and can restore complete browser
 * sessions from these snapshots.
 *
 * Key features include scope control (all windows vs current window), format selection
 * (structured JSON for backups, CSV for analysis, Markdown for readability), comprehensive
 * window restoration (creates new windows with preserved metadata), group restoration (recreates
 * tab groups with titles/colors), and snoozed tab restoration via SnoozeService integration.
 *
 * The service implements the 137-line battle-tested window creation logic that is reused by
 * WindowService for window snooze restoration. It handles complex edge cases like default tab
 * removal, group recreation across windows, error recovery for partial imports, and ID remapping
 * (old window/group IDs → new IDs after restoration).
 *
 * Export formats:
 * - JSON: Complete structured data for backups and restoration (default)
 * - CSV: Flat tab list for spreadsheet analysis
 * - Markdown: Human-readable session summary with tables and statistics
 *
 * Import scopes:
 * - 'new-windows': Create new windows for each window in import (preserves structure)
 * - 'current-window': Import all tabs into current window (flattens structure)
 * - 'missing-tabs': Open only the tabs that are not open any more, in the windows where they were
 * - 'replace-all': Import into new windows, then close the windows that were open before
 *
 * @module services/ExportImportService
 *
 * @architecture
 * - Layer: Execution Service (Data Management)
 * - Dependencies:
 *   - SnoozeService (snoozed tab restoration)
 *   - TabTimeService (when tabs were opened)
 *   - WindowService, ProgressiveSyncService (closing windows without changing their collections)
 *   - selectMissingTabs (which tabs are not open any more)
 *   - chrome.tabs (tab creation/query)
 *   - chrome.windows (window creation/management)
 *   - chrome.tabGroups (group creation/management)
 * - Used By: Background handlers, Dashboard export/import UI, ScheduledExportService, WindowService
 * - Reused By: WindowService (window restoration logic)
 *
 * @example
 * // Export all windows as JSON
 * import * as ExportImportService from './services/ExportImportService.js';
 *
 * const exportData = await ExportImportService.exportData(
 *   { scope: 'all-windows', format: 'json', includeRules: true },
 *   state
 * );
 *
 * @example
 * // Import session to new windows
 * const result = await ExportImportService.importData(
 *   importData,
 *   { scope: 'new-windows', importGroups: true },
 *   state,
 *   changeRules
 * );
 * console.log(`Restored ${result.imported.tabs} tabs in ${result.imported.windows} windows`);
 */
// Service for handling all export and import functionality.
import * as SnoozeService from './execution/SnoozeService.js';
import { closeTabs } from './execution/TabActionsService.js';
import { addTabTimes } from './execution/TabTimeService.js';
import { closeWindow } from './execution/WindowService.js';
import * as ProgressiveSyncService from './execution/ProgressiveSyncService.js';
import { selectMissingTabs } from './selection/selectMissingTabs.js';
import { createWindowWithTabsAndGroups, isSystemTab, openTabsInPlace } from './utils/windowCreation.js';
import { getLastUse } from './utils/lastUse.js';
import { isSameValue } from './utils/sameValue.js';
import { getAllCollections } from './utils/storage-queries.js';
import * as CollectionImportService from './execution/CollectionImportService.js';
import { buildMultipleCollectionExports, buildUncategorizedTasksExport } from './utils/collectionExportBuilder.js';
import { RULES_VERSION, updateOldRules } from '../lib/migrate-rules.js';
import { getDefaultFlags } from './selection/ruleProtection.js';
import { formatSnoozeReason } from './utils/snoozeFormatters.js';
import {
  getWindowNames,
  getDefaultWindowName,
  updateWindowNames,
  getWindowSignature
} from './utils/WindowNameService.js';

// Shown in exports for groups without a title
const UNNAMED_GROUP_LABEL = 'Unnamed Group';

// Helper functions for human-readable formatting
function getTimeAgo(timestamp, now) {
  const diff = now - timestamp;
  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) return `${days} day${days > 1 ? 's' : ''} ago`;
  if (hours > 0) return `${hours} hour${hours > 1 ? 's' : ''} ago`;
  if (minutes > 0) return `${minutes} minute${minutes > 1 ? 's' : ''} ago`;
  return 'Just now';
}

function getTimeUntil(timestamp, now) {
  const diff = timestamp - now;
  if (diff <= 0) return 'Now';

  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) return `In ${days} day${days > 1 ? 's' : ''}`;
  if (hours > 0) return `In ${hours} hour${hours > 1 ? 's' : ''}`;
  if (minutes > 0) return `In ${minutes} minute${minutes > 1 ? 's' : ''}`;
  return 'Soon';
}

function getColorHex(colorName) {
  const colors = {
    'grey': '#5f6368',
    'blue': '#1a73e8',
    'red': '#ea4335',
    'yellow': '#fbbc04',
    'green': '#34a853',
    'pink': '#ff6d91',
    'purple': '#9334e6',
    'cyan': '#00bcd4',
    'orange': '#ff9800'
  };
  return colors[colorName] || '#5f6368';
}

function getConditionsReadable(conditions) {
  if (!conditions) return 'No conditions';

  if (conditions.all && Array.isArray(conditions.all)) {
    return 'All conditions must be met';
  }
  if (conditions.any && Array.isArray(conditions.any)) {
    return 'Any condition must be met';
  }
  if (conditions.is && Array.isArray(conditions.is)) {
    return `Check: ${conditions.is[0]}`;
  }
  return 'Custom conditions';
}

function getActionsReadable(actions) {
  if (!actions || !Array.isArray(actions)) return 'No actions';

  return actions.map(action => {
    switch (action.type) {
    case 'close': return 'Close tab';
    case 'group': return `Group into "${action.group || 'unnamed'}"`;
    case 'snooze': return `Snooze for ${action.duration || 'default time'}`;
    case 'pin': return 'Pin tab';
    case 'unpin': return 'Unpin tab';
    case 'mute': return 'Mute tab';
    case 'unmute': return 'Unmute tab';
    default: return action.type;
    }
  }).join(', ');
}

async function buildJSONExport(tabs, windows, groups, options, state) {
  const now = new Date();
  const exportDate = now.toISOString();
  const exportDateReadable = now.toLocaleString();

  const windowNames = await getWindowNames(windows, tabs);
  const sessionWindows = windows.map(window => {
    const windowTabs = tabs.filter(t => t.windowId === window.id);
    const signature = getWindowSignature(windowTabs);
    return {
      id: `w${window.id}`,
      windowId: window.id,
      title: `Window ${window.id} - ${windowTabs.length} tabs`,
      name: windowNames[window.id] ?? null,
      signature,
      focused: window.focused,
      state: window.state,
      type: window.type,
      tabCount: windowTabs.length,
      tabs: windowTabs.map(t => `t${t.id}`)
    };
  });

  const currentTime = Date.now();

  const sessionTabs = (await addTabTimes(tabs)).map(tab => {
    const group = groups.find(g => g.id === tab.groupId);
    const createdAt = tab.createdAt || currentTime;
    const lastAccessedAt = getLastUse(tab) || currentTime;
    const createdAgo = getTimeAgo(createdAt, currentTime);
    const lastAccessedAgo = getTimeAgo(lastAccessedAt, currentTime);
    let domain = '';
    try {
      const url = new URL(tab.url);
      domain = url.hostname;
    } catch (e) {
      domain = tab.url.split('/')[0];
    }

    return {
      id: `t${tab.id}`,
      tabId: tab.id,
      windowId: `w${tab.windowId}`,
      groupId: tab.groupId !== -1 ? `g${tab.groupId}` : null,
      groupName: group ? group.title : null,
      url: tab.url,
      title: tab.title,
      domain: domain,
      favicon: tab.favIconUrl || '',
      pinned: tab.pinned,
      position: tab.index,
      active: tab.active,
      audible: tab.audible,
      muted: tab.mutedInfo ? tab.mutedInfo.muted : false,
      createdAt: new Date(createdAt).toISOString(),
      createdReadable: createdAgo,
      lastAccessedAt: new Date(lastAccessedAt).toISOString(),
      lastAccessedReadable: lastAccessedAgo
    };
  });

  const sessionGroups = groups.map(group => {
    const window = windows.find(w => w.id === group.windowId);
    const groupTabs = tabs.filter(t => t.groupId === group.id);

    return {
      id: `g${group.id}`,
      groupId: group.id,
      windowId: `w${group.windowId}`,
      windowTitle: window ? `Window ${window.id}` : 'Unknown Window',
      title: group.title || '',
      name: group.title || UNNAMED_GROUP_LABEL,
      color: group.color,
      colorHex: getColorHex(group.color),
      collapsed: group.collapsed,
      tabCount: groupTabs.length,
      tabIds: groupTabs.map(t => `t${t.id}`)
    };
  });

  const exportData = {
    format: 'TabMaster Export v2.0',
    created: exportDate,
    createdReadable: exportDateReadable,
    scope: options.scope || 'all-windows',
    description: options.includeTabs === false
      ? 'Without open tabs'
      : `${formatCount(tabs.length, 'tab')} across ${formatCount(windows.length, 'window')}`,
    browser: navigator.userAgent,
    extension: {
      name: 'TabTaskTick',
      version: chrome.runtime.getManifest().version
    },
    session: {
      summary: [formatCount(windows.length, 'window'), formatCount(tabs.length, 'tab'), formatCount(groups.length, 'group')].join(', '),
      windows: sessionWindows,
      tabs: sessionTabs,
      groups: sessionGroups
    },
    extensionData: {}
  };

  if (options.includeRules !== false) {
    exportData.extensionData.rulesVersion = RULES_VERSION;
    exportData.extensionData.rules = state.rules.map(rule => ({
      ...rule,
      conditionsReadable: getConditionsReadable(rule.conditions),
      actionsReadable: getActionsReadable(rule.actions)
    }));
  }

  if (options.includeSnoozed !== false) {
    const snoozedTabs = await SnoozeService.getSnoozedTabs();
    exportData.extensionData.snoozedTabs = snoozedTabs.map(tab => ({
      ...tab,
      wakeTimeReadable: tab.snoozeUntil ? getTimeUntil(tab.snoozeUntil, currentTime) : 'Unknown',
      snoozedReadable: tab.createdAt ? getTimeAgo(tab.createdAt, currentTime) : 'Unknown'
    }));
  }

  if (options.includeSettings !== false) {
    exportData.extensionData.settings = state.settings;
  }

  if (options.includeStatistics !== false) {
    exportData.extensionData.statistics = state.statistics;
  }

  // Include collections and tasks (from IndexedDB)
  if (options.includeCollections !== false) {
    // An error ends the export: a backup without collections must not look like a complete one
    const collectionIds = (await getAllCollections()).map(collection => collection.id);
    exportData.extensionData.collections = await buildMultipleCollectionExports(collectionIds, {
      includeTasks: true,
      includeSettings: true,
      includeMetadata: true // Include timestamps in full backups
    });
    exportData.extensionData.tasks = await buildUncategorizedTasksExport();
  }

  return exportData;
}

/**
 * What each window is called in an export that people read, by its ID. No name comes twice: in a
 * spreadsheet, it is the only thing that tells the windows apart
 */
async function getShownWindowNames(windows, tabs) {
  const givenNames = await getWindowNames(windows, tabs);
  const used = new Set();
  return Object.fromEntries(windows.map(({ id }, index) => {
    const windowTabs = tabs.filter(tab => tab.windowId === id);
    const wanted = givenNames[id] ?? getDefaultWindowName(windowTabs, index + 1);
    let name = wanted;
    for (let number = 2; used.has(name); number++) name = `${wanted} ${number}`;
    used.add(name);
    return [id, name];
  }));
}

async function buildCSVExport(tabs, windows, groups) {
  const windowNames = await getShownWindowNames(windows, tabs);
  const headers = ['Window', 'Group', 'Position', 'Title', 'URL', 'Domain', 'Pinned', 'Active', 'Created', 'Last Accessed'];
  const rows = [headers];

  (await addTabTimes(tabs)).forEach(tab => {
    const group = groups.find(g => g.id === tab.groupId);
    let domain = '';
    try {
      const url = new URL(tab.url);
      domain = url.hostname;
    } catch (e) {
      domain = tab.url.split('/')[0];
    }

    const row = [
      windowNames[tab.windowId],
      group ? group.title : '',
      tab.index.toString(),
      tab.title,
      tab.url,
      domain,
      tab.pinned ? 'true' : 'false',
      tab.active ? 'true' : 'false',
      tab.createdAt ? new Date(tab.createdAt).toLocaleString() : '',
      getLastUse(tab) ? new Date(getLastUse(tab)).toLocaleString() : ''
    ];

    rows.push(row);
  });

  const csv = rows.map(row =>
    row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(',')
  ).join('\n');

  return { csv, format: 'csv' };
}

/** Shows a text as it is: a "|" would end the cell of a table, and brackets the text of a link */
function escapeMarkdown(text) {
  return String(text ?? '').replace(/\s+/g, ' ').replace(/[\\`*_[\]<|]/g, '\\$&');
}

/** Encodes what would end a link or a cell. The address stays the same */
function escapeMarkdownUrl(url) {
  return url.replace(/[()|<>\s]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function formatCount(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

async function buildMarkdownExport(tabs, windows, groups, options, state) {
  const windowNames = await getShownWindowNames(windows, tabs);
  const snoozedTabs = options.includeSnoozed !== false ? await SnoozeService.getSnoozedTabs() : [];
  const activeRules = options.includeRules !== false ? state.rules.filter(rule => rule.enabled) : [];
  const getGroupName = group => escapeMarkdown(group.title || UNNAMED_GROUP_LABEL);

  let markdown = `# TabTaskTick Export - ${new Date().toLocaleDateString()}\n\n`;

  markdown += '## Summary\n';
  if (options.includeTabs !== false) {
    markdown += `- **Open Tabs**: ${tabs.length} in ${formatCount(windows.length, 'window')}\n`;
    if (options.includeGroups !== false) markdown += `- **Tab Groups**: ${groups.length}\n`;
  }
  if (snoozedTabs.length > 0) markdown += `- **Snoozed Tabs**: ${snoozedTabs.length}\n`;
  if (activeRules.length > 0) markdown += `- **Active Rules**: ${activeRules.length}\n`;
  markdown += '\n';

  if (windows.length > 0) markdown += '## Windows\n\n';

  windows.forEach(window => {
    const windowTabs = tabs.filter(t => t.windowId === window.id);
    const sections = groups.filter(g => g.windowId === window.id)
      .map(group => ({ name: getGroupName(group), tabs: windowTabs.filter(t => t.groupId === group.id) }));
    const ungroupedTabs = windowTabs.filter(t => t.groupId === -1);
    if (ungroupedTabs.length > 0) {
      sections.push({ name: options.includeGroups === false ? null : 'Ungrouped Tabs', tabs: ungroupedTabs });
    }

    markdown += `### ${escapeMarkdown(windowNames[window.id])} (${formatCount(windowTabs.length, 'tab')})\n\n`;

    for (const section of sections) {
      if (section.name) markdown += `#### ${section.name} (${section.tabs.length})\n`;
      section.tabs.forEach((tab, index) => {
        const link = `[${escapeMarkdown(tab.title || tab.url)}](${escapeMarkdownUrl(tab.url)})`;
        markdown += `${index + 1}. ${link}${tab.pinned ? ' 📌' : ''}\n`;
      });
      markdown += '\n';
    }
  });

  if (snoozedTabs.length > 0) {
    markdown += '## Snoozed Tabs\n';
    markdown += '| Title | URL | Wake Time | Snoozed By |\n';
    markdown += '|-------|-----|-----------|------------|\n';

    snoozedTabs.forEach(tab => {
      const wakeTime = tab.snoozeUntil ? new Date(tab.snoozeUntil).toLocaleString() : 'Unknown';
      const snoozedBy = formatSnoozeReason(tab.snoozeReason) || 'You';
      markdown += `| ${escapeMarkdown(tab.title)} | <${escapeMarkdownUrl(tab.url)}> | ${wakeTime} | ${escapeMarkdown(snoozedBy)} |\n`;
    });
    markdown += '\n';
  }

  if (activeRules.length > 0) {
    markdown += '## Active Rules\n';
    activeRules.forEach((rule, index) => {
      markdown += `${index + 1}. ${escapeMarkdown(rule.name)}\n`;
    });
  }

  return { markdown, format: 'markdown' };
}

/** What is open now, in one window or in all of them */
async function getOpenTabs({ windowId, withGroups }) {
  const query = windowId ? { windowId } : {};

  // Private windows are only saved if the user asks for that very window
  const isWanted = item => windowId || !item.incognito;
  const tabs = (await chrome.tabs.query(query)).filter(isWanted).map(tab => ({
    ...tab,
    url: tab.url || tab.pendingUrl, // Until its page answers, a new tab has no address of its own
    groupId: withGroups ? tab.groupId : -1
  }));
  const windows = windowId
    ? [await chrome.windows.get(windowId)]
    : (await chrome.windows.getAll()).filter(isWanted);
  const tabGroupIds = new Set(tabs.map(tab => tab.groupId));
  const groups = (await chrome.tabGroups.query(query)).filter(group => tabGroupIds.has(group.id));
  return { tabs, windows, groups };
}

/**
 * Exports browser session data in specified format.
 *
 * Creates a complete snapshot of the current browser state including tabs, windows,
 * groups, rules, settings, snoozed tabs, and statistics. Supports three output formats
 * optimized for different use cases. The export can be scoped to all windows or just
 * the current window.
 *
 * JSON format includes complete structured data suitable for backups and restoration.
 * CSV format provides a flat tab list suitable for spreadsheet analysis. Markdown
 * format creates a human-readable report with tables and statistics.
 *
 * @param {Object} [options={}] - Export configuration
 * @param {string} [options.scope='all-windows'] - Export scope: 'all-windows' or 'current-window'
 * @param {string} [options.format='json'] - Output format: 'json', 'csv', or 'markdown'
 * @param {number} [options.currentWindowId=null] - Window ID (required if scope='current-window')
 * @param {boolean} [options.includeTabs=true] - Include the open tabs and their windows. Without them, a
 *   JSON export has the same form, with empty lists in `session`. A CSV export has nothing but tabs
 * @param {boolean} [options.includeGroups=true] - Include which tabs are in which group
 * @param {boolean} [options.includeRules=false] - Include automation rules in export
 * @param {boolean} [options.includeSnoozed=false] - Include snoozed tabs in export
 * @param {boolean} [options.includeSettings=false] - Include extension settings in export
 * @param {boolean} [options.includeStatistics=false] - Include usage statistics in export
 * @param {boolean} [options.includeCollections=false] - Include collections and tasks from IndexedDB in export
 * @param {Object} state - Background state object (rules, settings)
 *
 * @returns {Promise<Object>} Export result
 * @returns {Object} return.session - Session data (tabs, windows, groups)
 * @returns {Array} return.session.tabs - Tab objects with metadata
 * @returns {Array} return.session.windows - Window objects with metadata
 * @returns {Array} return.session.groups - Group objects with colors/titles
 * @returns {Array} [return.rules] - Automation rules (if includeRules=true)
 * @returns {Array} [return.snoozedTabs] - Snoozed tabs (if includeSnoozed=true)
 * @returns {Object} [return.settings] - Extension settings (if includeSettings=true)
 * @returns {Object} [return.statistics] - Usage stats (if includeStatistics=true)
 * @returns {Array} [return.collections] - Collections with folders, tabs, and tasks (if includeCollections=true)
 * @returns {Object} return.meta - Export metadata (date, version, counts)
 * @returns {string} [return.format] - Format identifier (for CSV/Markdown)
 *
 * @example
 * // Full backup export (JSON)
 * const backup = await exportData(
 *   {
 *     scope: 'all-windows',
 *     format: 'json',
 *     includeRules: true,
 *     includeSnoozed: true,
 *     includeSettings: true,
 *     includeStatistics: true
 *   },
 *   state
 * );
 *
 * @example
 * // Only the rules and settings, for another computer
 * const settings = await exportData(
 *   { includeTabs: false, includeSnoozed: false, includeStatistics: false, includeCollections: false },
 *   state
 * );
 *
 * @example
 * // CSV export for analysis
 * const csv = await exportData(
 *   { scope: 'all-windows', format: 'csv' },
 *   state
 * );
 *
 * @example
 * // Markdown report for current window
 * const report = await exportData(
 *   { scope: 'current-window', format: 'markdown', currentWindowId: 123 },
 *   state
 * );
 */
export async function exportData(options = {}, state) {
  const {
    scope = 'all-windows',
    format = 'json',
    currentWindowId = null
  } = options;

  const { tabs, windows, groups } = options.includeTabs === false
    ? { tabs: [], windows: [], groups: [] }
    : await getOpenTabs({ windowId: scope === 'current-window' ? currentWindowId : null, withGroups: options.includeGroups !== false });

  switch (format) {
  case 'json':
    return await buildJSONExport(tabs, windows, groups, options, state);
  case 'csv':
    return await buildCSVExport(tabs, windows, groups);
  case 'markdown':
    return await buildMarkdownExport(tabs, windows, groups, options, state);
  default:
    return await buildJSONExport(tabs, windows, groups, options, state);
  }
}

/**
 * Reads a numeric ID from an export field, with or without its letter prefix ('w12', 'g7', 12).
 */
function parseExportId(value, prefix) {
  if (value === null || value === undefined) return null;
  const id = parseInt(String(value).replace(prefix, ''), 10);
  return Number.isNaN(id) ? null : id;
}

function getExportWindowId(windowData) {
  return windowData.windowId ?? parseExportId(windowData.id, 'w');
}

/**
 * Splits the exported tabs by the window they came from, in export order.
 * Tabs whose window is missing from the export get a window of their own rather than being dropped.
 */
function groupTabsBySourceWindow(tabs, windows) {
  const sourceWindows = new Map(
    windows.map(windowData => [getExportWindowId(windowData), { state: windowData.state, tabs: [] }])
  );
  for (const tab of tabs) {
    const windowId = parseExportId(tab.windowId, 'w');
    if (!sourceWindows.has(windowId)) sourceWindows.set(windowId, { state: 'normal', tabs: [] });
    sourceWindows.get(windowId).tabs.push(tab);
  }
  return sourceWindows;
}

/**
 * Maps exported group IDs to the group info windowCreation expects.
 */
function getImportGroupInfo(groups) {
  return new Map(groups.map(group => {
    // Exports made before `title` was added only have the display name
    const title = group.title ?? (group.name === UNNAMED_GROUP_LABEL ? '' : group.name);
    const groupId = group.groupId ?? parseExportId(group.id, 'g');
    return [groupId, { groupId, name: title || '', color: group.color, collapsed: group.collapsed }];
  }));
}

/**
 * Compares the tabs of a backup with those that are open now.
 *
 * @returns {Promise<Map<number, {openWindowId: number|null, tabs: Object[]}>>} By the ID of the window in
 *   the backup, as selectMissingTabs returns them
 */
async function compareWithOpenTabs(tabs, windows) {
  const names = new Map(windows.map(windowData => [getExportWindowId(windowData), windowData.name]));
  const savedWindows = [...groupTabsBySourceWindow(tabs, windows)].map(([id, sourceWindow]) => ({
    id,
    name: names.get(id),
    tabs: sourceWindow.tabs
      .map(tab => ({ id: tab.tabId, url: tab.url, pinned: tab.pinned, exported: tab }))
      .sort((a, b) => (a.exported.position ?? 0) - (b.exported.position ?? 0))
  }));

  const open = await getOpenTabs({ withGroups: true });
  const openNames = await getWindowNames(open.windows, open.tabs);
  const compared = selectMissingTabs({
    savedWindows,
    openWindows: open.windows.map(({ id, type }) => (
      { id, type, name: openNames[id], tabs: open.tabs.filter(tab => tab.windowId === id) }
    )),
    snoozedTabs: await SnoozeService.getSnoozedTabs()
  });
  return new Map(compared.map(({ id, openWindowId, tabs: windowTabs }) => [id, {
    openWindowId,
    tabs: windowTabs.map(({ tab, openTabId, isSnoozed }) => ({ tab: tab.exported, openTabId, isSnoozed }))
  }]));
}

/** A file can come from anywhere, so any of these lists can be missing */
const readSession = session => ({ tabs: session?.tabs ?? [], windows: session?.windows ?? [], groups: session?.groups ?? [] });

const isMissing = ({ openTabId, isSnoozed }) => openTabId === null && !isSnoozed;

/**
 * Says which tabs of a backup importData would open with the scope 'missing-tabs', and where.
 *
 * @param {Object} data - As for importData
 * @returns {Promise<{total: number, missing: number, snoozed: number, windows: Object[]}>} `windows` are
 *   those from which tabs are missing: `{ name, openWindowName, tabs: [{ title, url }] }`.
 *   `openWindowName` is null if they open in a new window
 */
export async function getMissingTabs({ session }) {
  const { tabs, windows } = readSession(session);
  const compared = await compareWithOpenTabs(tabs, windows);
  const open = await getOpenTabs({ withGroups: false });
  const openWindowNames = await getShownWindowNames(open.windows, open.tabs);

  const everyTab = [...compared.values()].flatMap(window => window.tabs);
  return {
    total: everyTab.length,
    missing: everyTab.filter(isMissing).length,
    snoozed: everyTab.filter(({ isSnoozed }) => isSnoozed).length,
    windows: [...compared].map(([id, { openWindowId, tabs: windowTabs }], index) => ({
      name: windows.find(windowData => getExportWindowId(windowData) === id)?.name
        || getDefaultWindowName(windowTabs.map(({ tab }) => tab), index + 1),
      openWindowName: openWindowNames[openWindowId] ?? null,
      tabs: windowTabs.filter(isMissing).map(({ tab }) => ({ title: tab.title || tab.url, url: tab.url }))
    })).filter(window => window.tabs.length > 0)
  };
}

/**
 * Opens the exported tabs, one source window at a time.
 *
 * With scope 'current-window' everything goes into the last focused window. With 'missing-tabs', the
 * tabs that are not open any more go back to their windows, if these are open. Otherwise each source
 * window becomes a new window.
 */
async function importTabsAndGroups(tabs, groups, windows, scope, importGroups) {
  const result = {
    tabCount: 0,
    groupCount: 0,
    windowCount: 0,
    failedTabCount: 0,
    skippedTabCount: 0,
    errors: [],
    warnings: []
  };
  const isOnlyMissing = scope === 'missing-tabs';
  const compared = isOnlyMissing ? await compareWithOpenTabs(tabs, windows) : null;
  const currentWindowId = scope === 'current-window'
    ? (await chrome.windows.getLastFocused({ windowTypes: ['normal'] })).id
    : null;
  const groupInfoById = importGroups ? getImportGroupInfo(groups) : new Map();
  const windowIdMap = new Map(); // Exported window ID -> new window ID

  const describeTab = tab => {
    const groupId = parseExportId(tab.groupId, 'g');
    return {
      url: tab.url || 'about:blank',
      pinned: tab.pinned || false,
      groupKey: groupInfoById.has(groupId) ? `group-${groupId}` : null,
      groupInfo: groupInfoById.get(groupId) || null,
      metadata: tab // Holds the position used for ordering
    };
  };

  for (const [sourceWindowId, sourceWindow] of groupTabsBySourceWindow(tabs, windows)) {
    const restorableTabs = sourceWindow.tabs.filter(tab => !isSystemTab(tab.url));
    const skippedCount = sourceWindow.tabs.length - restorableTabs.length;
    if (skippedCount > 0) {
      result.skippedTabCount += skippedCount;
      result.warnings.push(`Skipped ${skippedCount} browser pages that cannot be imported`);
    }

    const { openWindowId, tabs: comparedTabs } = compared?.get(sourceWindowId) ?? {};
    const tabsToOpen = isOnlyMissing ? comparedTabs.filter(isMissing).map(({ tab }) => tab) : restorableTabs;
    if (tabsToOpen.length === 0) continue;

    try {
      const isNewWindow = !currentWindowId && !openWindowId;
      const created = openWindowId
        ? await openTabsInPlace({
          windowId: openWindowId,
          tabs: comparedTabs.filter(({ isSnoozed }) => !isSnoozed)
            .map(({ tab, openTabId }) => ({ ...describeTab(tab), openTabId }))
        })
        : await createWindowWithTabsAndGroups({
          tabs: tabsToOpen.map(describeTab),
          createNewWindow: isNewWindow,
          windowId: currentWindowId,
          // Only the first window takes focus. None does if the user stays in a window that is open
          focused: !isOnlyMissing && result.windowCount === 0,
          windowState: sourceWindow.state
        });

      result.tabCount += created.stats.tabsCreated;
      result.groupCount += created.stats.groupsCreated;
      result.failedTabCount += created.stats.tabsFailed;
      result.errors.push(...created.stats.warnings);
      if (isNewWindow) {
        result.windowCount++;
        windowIdMap.set(sourceWindowId, created.windowId);
      }
    } catch (error) {
      console.error(`Failed to restore window ${sourceWindowId}:`, error);
      result.failedTabCount += tabsToOpen.length;
      result.errors.push(`Could not restore a window: ${error.message}`);
    }
  }

  // Restore custom window names. Windows that were open already keep theirs, and the current one
  // can hold the tabs of several windows
  await restoreWindowNames(windows, windowIdMap, tabs);
  return result;
}

async function restoreWindowNames(windows, windowIdMap, tabs) {
  try {
    const namedWindows = windows.filter(w => w && w.name);
    if (namedWindows.length === 0) return;

    const windowNames = {};
    const windowSignatures = {};

    for (const windowData of namedWindows) {
      const newId = windowIdMap.get(getExportWindowId(windowData));
      if (newId == null) continue;

      windowNames[newId] = windowData.name;

      // Key the name by signature too, so it survives future window-ID changes.
      // Prefer the signature from the export; recompute from the imported tabs
      // for older exports that predate the signature field.
      let signature = windowData.signature;
      if (!signature) {
        const windowTabs = tabs.filter(t => t.windowId === windowData.id);
        signature = getWindowSignature(windowTabs);
      }
      if (signature) windowSignatures[signature] = windowData.name;
    }

    await updateWindowNames(windowNames, windowSignatures);
  } catch (error) {
    console.error('Failed to restore window names:', error);
  }
}

/**
 * Checks whether a rule of a backup is one that exists already.
 *
 * The name alone does not tell: several rules can share it. The ID does, unless an earlier version has
 * imported the rule, because it got a new ID then. In that case it has to do exactly the same.
 */
function isSameRule(rule, importedRule) {
  if (rule.name !== importedRule.name) return false;
  if (rule.id === importedRule.id) return true;

  const getContent = ({ trigger, when, then, flags, tabLimit, conditions, actions }) => (
    [trigger, when, then, flags, tabLimit, conditions, actions]
  );
  return isSameValue(getContent(rule), getContent(importedRule));
}

/**
 * Closes the tabs that were open before an import. Collections that are open in their windows keep
 * all their tabs: closing a window means "keep what is saved", closing a tab means "remove it".
 */
async function closeExistingTabs(existingTabIds) {
  await ProgressiveSyncService.flush() // What was changed in the last seconds is not saved yet
    .catch(error => console.error('Failed to save collections before closing their windows:', error));

  const closedBy = { type: 'import', time: Date.now() };
  const openTabs = await chrome.tabs.query({});
  for (const windowId of new Set(openTabs.map(tab => tab.windowId))) {
    const tabIds = openTabs.filter(tab => tab.windowId === windowId).map(tab => tab.id);
    const oldTabIds = tabIds.filter(id => existingTabIds.includes(id));

    if (oldTabIds.length === tabIds.length) {
      await closeWindow(windowId, { closedBy });
    } else if (oldTabIds.length > 0) {
      // Something else was opened in this window meanwhile. It stays, so the window does
      await ProgressiveSyncService.releaseWindow(windowId);
      await closeTabs(oldTabIds, { closedBy });
    }
  }
}

async function importRules({ rules: importedRules, rulesVersion }, settings, changeRules) {
  const result = { imported: 0, switchedOff: 0, errors: [] };
  try {
    await changeRules(currentRules => {
      const rules = [...currentRules];
      const importedIds = new Set(); // Every rule of the backup needs one of its own
      for (const importedRule of importedRules) {
        try {
          const [ruleData] = updateOldRules([importedRule], rulesVersion, getDefaultFlags(settings));
          if (ruleData.switchedOffByUpdate && importedRule.enabled) result.switchedOff++;
          const index = rules.findIndex(rule => !importedIds.has(rule.id) && isSameRule(rule, ruleData));
          let id;
          if (index >= 0) {
            ({ id } = rules[index]);
            rules[index] = { ...rules[index], ...ruleData, id, updatedAt: Date.now() };
          } else {
            // With its ID it is recognized when the backup is imported again
            const isFree = ruleData.id && !rules.some(rule => rule.id === ruleData.id);
            id = isFree ? ruleData.id : `rule_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
            rules.push({ ...ruleData, id, createdAt: Date.now(), updatedAt: Date.now() });
          }
          importedIds.add(id);
          result.imported++;
        } catch (e) {
          result.errors.push(`Failed to import rule "${importedRule?.name}": ${e.message}`);
        }
      }
      return rules;
    }, { runStarted: false }); // Rules must not act on tabs that were only just restored
  } catch (error) {
    console.error('Failed to import rules:', error);
    result.errors.push(error.message);
  }
  return result;
}

/** Adds the snoozed tabs of a backup, except those that are still snoozed */
async function importSnoozedTabs(snoozedTabs) {
  const result = { imported: 0, errors: [] };
  const entries = [];
  const present = await SnoozeService.getSnoozedTabs();
  // Imported tabs used to get new IDs, so the ID alone does not tell. Each tab stands for one in the backup
  const takePresent = isSame => {
    const index = present.findIndex(isSame);
    return index !== -1 && present.splice(index, 1).length > 0;
  };

  for (const tabData of snoozedTabs) {
    if (!tabData?.url) {
      result.errors.push('Skipped a snoozed tab without a URL');
      continue;
    }
    if (tabData.url.startsWith('chrome://') || tabData.url.startsWith('edge://') || tabData.url.startsWith('about:')) {
      result.errors.push(`Skipped restricted snoozed URL: ${tabData.url}`);
      continue;
    }
    if (takePresent(tab => tab.id === tabData.id) || takePresent(tab =>
      tab.url === tabData.url && tab.snoozeUntil === tabData.snoozeUntil && tab.windowSnoozeId === tabData.windowSnoozeId)) {
      continue;
    }
    entries.push({
      ...tabData,
      id: tabData.id || `snoozed_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`,
      createdAt: tabData.createdAt || Date.now()
    });
  }

  try {
    await SnoozeService.addSnoozedTabs(entries);
    result.imported = entries.length;
  } catch (error) {
    console.error('Failed to import snoozed tabs:', error);
    result.errors.push(`Failed to import snoozed tabs: ${error.message}`);
  }
  return result;
}

/**
 * Imports browser session data from export file.
 *
 * Restores a complete browser session from export data, including tabs, windows, groups,
 * rules, and snoozed tabs. Supports three import scopes that control how the session is
 * restored. Windows, tabs and groups are created by utils/windowCreation.
 *
 * Import process:
 * 1. Validate import data structure
 * 2. Create windows, tabs and groups (if shouldImportTabs=true, groups if importGroups=true)
 * 3. Import automation rules (if shouldImportRules=true)
 * 4. Restore snoozed tabs via SnoozeService (if shouldImportSnoozed=true)
 * 5. Import settings (if importSettings=true)
 * 6. Import collections and tasks (if shouldImportCollections=true)
 * 7. With scope 'replace-all', close the tabs that were open when the import started. This
 *    happens last, and only if every tab in the backup opened.
 *
 * The function provides detailed results including success/failure status, counts of
 * imported items, error messages, and warnings. Partial imports are supported - some
 * items can succeed while others fail.
 *
 * @param {Object} data - Export data (from exportData function)
 * @param {Object} [data.session] - Session data
 * @param {Array} data.session.tabs - Tab objects to restore. Empty in an export without tabs
 * @param {Array} data.session.windows - Window objects to create
 * @param {Array} data.session.groups - Group objects to recreate
 * @param {Object} [data.extensionData] - Extension data (rules, snoozed tabs, settings)
 * @param {Array} [data.extensionData.rules] - Automation rules
 * @param {number} [data.extensionData.rulesVersion] - Missing in backups of older versions. Their rules are updated
 * @param {Array} [data.extensionData.snoozedTabs] - Snoozed tabs
 * @param {Object} [data.extensionData.settings] - Extension settings
 * @param {Object} [options={}] - Import configuration
 * @param {boolean} [options.shouldImportTabs=true] - Whether to open the tabs. If not, no window is changed,
 *   whatever the scope is
 * @param {string} [options.scope='new-windows'] - Import scope: 'new-windows', 'current-window',
 *   'missing-tabs' (see getMissingTabs) or 'replace-all'
 * @param {boolean} [options.importGroups=true] - Whether to recreate tab groups
 * @param {boolean} [options.shouldImportRules=true] - Whether to import automation rules
 * @param {boolean} [options.shouldImportSnoozed=true] - Whether to restore snoozed tabs
 * @param {boolean} [options.importSettings=false] - Whether to import extension settings
 * @param {boolean} [options.shouldImportCollections=true] - Whether to import collections and tasks from IndexedDB
 * @param {Object} state - Background state object (for rules/settings)
 * @param {function(function(Array): Array, Object): Promise} changeRules - The background's function to
 *   change, store and schedule the rules
 *
 * @returns {Promise<Object>} Import result
 * @returns {boolean} return.success - False if the import failed or any tab could not be opened
 * @returns {Object} return.imported - Counts of imported items
 * @returns {number} return.imported.windows - Number of windows created
 * @returns {number} return.imported.tabs - Number of tabs restored
 * @returns {number} return.imported.groups - Number of groups recreated
 * @returns {number} return.imported.rules - Number of rules imported
 * @returns {number} return.imported.snoozed - Number of snoozed tabs restored
 * @returns {boolean} return.imported.settings - Whether the settings were replaced
 * @returns {number} [return.imported.collections] - Number of collections imported (if shouldImportCollections=true)
 * @returns {number} [return.imported.tasks] - Number of tasks imported (if shouldImportCollections=true)
 * @returns {Object} return.failed - Counts of items that could not be imported
 * @returns {number} return.failed.tabs - Tabs that should have opened but did not. Browser pages
 *   such as chrome:// are not counted; they are listed in warnings.
 * @returns {number} return.rulesSwitchedOff - Imported rules that the update of old rules has switched off
 * @returns {boolean} return.replacedExisting - Whether the previously open tabs were closed
 * @returns {Array<string>} return.errors - Error messages (empty if no errors)
 * @returns {Array<string>} return.warnings - Warning messages (non-fatal issues)
 *
 * @throws {Error} If import data is invalid or missing required fields
 *
 * @example
 * // Import to new windows (preserves structure)
 * const result = await importData(
 *   exportData,
 *   { scope: 'new-windows', importGroups: true },
 *   state,
 *   changeRules
 * );
 * console.log(`Imported ${result.imported.tabs} tabs in ${result.imported.windows} windows`);
 *
 * @example
 * // Import to current window (flatten structure)
 * const result = await importData(
 *   exportData,
 *   { scope: 'current-window', importGroups: false },
 *   state,
 *   changeRules
 * );
 *
 * @example
 * // Replace all windows (closes what was open, once the backup has opened)
 * const result = await importData(
 *   exportData,
 *   { scope: 'replace-all', importGroups: true },
 *   state,
 *   changeRules
 * );
 *
 * @example
 * // Open what was lost since the backup, and leave everything else as it is
 * const result = await importData(
 *   exportData,
 *   { scope: 'missing-tabs', shouldImportRules: false, shouldImportSnoozed: false, shouldImportCollections: false },
 *   state,
 *   changeRules
 * );
 *
 * @example
 * // Handle partial import with errors
 * const result = await importData(exportData, options, state, changeRules);
 * if (result.errors.length > 0) {
 *   console.warn(`${result.errors.length} errors during import:`, result.errors);
 * }
 * if (result.warnings.length > 0) {
 *   console.info(`${result.warnings.length} warnings:`, result.warnings);
 * }
 */
export async function importData(data, options = {}, state, changeRules) {
  const {
    shouldImportTabs = true,
    scope = 'new-windows',
    importGroups = true,
    shouldImportRules = true,
    shouldImportSnoozed = true,
    importSettings = false,
    shouldImportCollections = true
  } = options;

  const result = {
    success: false,
    imported: { windows: 0, tabs: 0, groups: 0, rules: 0, snoozed: 0, settings: false },
    failed: { tabs: 0 },
    rulesSwitchedOff: 0,
    replacedExisting: false,
    errors: [],
    warnings: []
  };

  try {
    if (!data?.session && !data?.extensionData) throw new Error('Invalid import data: missing session information');
    const { tabs, windows, groups } = readSession(shouldImportTabs ? data.session : null);
    if (!Array.isArray(tabs)) throw new Error('Invalid import data: tabs are not a list');

    // Remember tabs, not windows: anything opened while importing must survive
    const isReplacing = scope === 'replace-all' && tabs.length > 0;
    const existingTabIds = isReplacing
      ? (await chrome.tabs.query({})).filter(tab => !tab.incognito).map(tab => tab.id) // Backups have no private tabs
      : [];

    if (tabs.length > 0) {
      const importResult = await importTabsAndGroups(tabs, groups, windows, scope, importGroups);
      result.imported.tabs = importResult.tabCount;
      result.imported.groups = importResult.groupCount;
      result.imported.windows = importResult.windowCount;
      result.failed.tabs = importResult.failedTabCount;
      result.errors.push(...importResult.errors);
      result.warnings.push(...importResult.warnings);
    }

    if (shouldImportRules && data.extensionData && data.extensionData.rules) {
      // Rules of an older version did what the settings said
      const settings = { ...state.settings, ...(importSettings && data.extensionData.settings) };
      const rulesResult = await importRules(data.extensionData, settings, changeRules);
      result.imported.rules = rulesResult.imported;
      result.rulesSwitchedOff = rulesResult.switchedOff;
      if (rulesResult.errors.length > 0) result.errors.push(...rulesResult.errors);
    }

    if (shouldImportSnoozed && data.extensionData && data.extensionData.snoozedTabs) {
      const snoozedResult = await importSnoozedTabs(data.extensionData.snoozedTabs);
      result.imported.snoozed = snoozedResult.imported;
      if (snoozedResult.errors.length > 0) result.errors.push(...snoozedResult.errors);
    }

    if (importSettings && data.extensionData && data.extensionData.settings) {
      try {
        state.settings = { ...state.settings, ...data.extensionData.settings };
        await chrome.storage.local.set({ settings: state.settings });
        result.imported.settings = true;
      } catch (e) {
        result.errors.push('Failed to import settings: ' + e.message);
      }
    }

    // Import collections and tasks if present in export data
    const { collections = [], tasks = [] } = data.extensionData || {};
    if (shouldImportCollections && (collections.length > 0 || tasks.length > 0)) {
      try {
        // Build import doc in CollectionImportService format
        const collectionsImportDoc = {
          version: '1.1',
          exportedAt: Date.now(),
          collections,
          tasks
        };

        // Use CollectionImportService to import collections
        const collectionsResult = await CollectionImportService.importCollections(collectionsImportDoc, {
          mode: 'merge', // Always merge - don't replace existing collections
          importTasks: true,
          importSettings: true
        });

        result.imported.collections = collectionsResult.stats.collectionsImported;
        result.imported.tasks = collectionsResult.stats.tasksImported;

        // Add any errors from collection import
        if (collectionsResult.errors.length > 0) {
          result.errors.push(...collectionsResult.errors.map(e =>
            `Collection "${e.collectionName}": ${e.error}`
          ));
        }

        // Add any warnings from collection import
        if (collectionsResult.stats.warnings.length > 0) {
          result.warnings.push(...collectionsResult.stats.warnings);
        }
      } catch (e) {
        console.error('Failed to import collections:', e);
        result.errors.push('Failed to import collections: ' + e.message);
      }
    }

    result.success = result.failed.tabs === 0;

    if (isReplacing) {
      if (result.success && result.imported.tabs > 0) {
        await closeExistingTabs(existingTabIds);
        result.replacedExisting = true;
      } else {
        result.warnings.push('Existing windows were kept because the backup was not fully restored');
      }
    }
  } catch (error) {
    console.error('Import failed:', error);
    result.success = false;
    result.errors.push(error.message);
  }
  return result;
}
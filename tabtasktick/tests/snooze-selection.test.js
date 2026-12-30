/**
 * Snoozing what the user has selected: whole windows as windows, everything else as tabs, and what
 * the dialog says about it.
 */

import { jest } from '@jest/globals';
import { createFakeBrowser, urls } from './utils/fake-browser.js';

const HOUR = 60 * 60 * 1000;
const { i18n } = chrome;
let browser, whole, part;
let detectSnoozeOperations, validateTabIds, executeSnoozeOperations, validateOperations, SnoozeService;
let formatSnoozeTitle, formatSnoozeDescription, formatOperationCount, formatRestorationMode, formatSnoozeReason;

beforeEach(async () => {
  browser = createFakeBrowser();
  globalThis.chrome = { ...browser.chrome, i18n };
  jest.resetModules(); // The list of snoozed tabs is kept in memory
  ({ detectSnoozeOperations, validateTabIds } = await import('../services/selection/detectSnoozeOperations.js'));
  ({ executeSnoozeOperations, validateOperations } = await import('../services/execution/executeSnoozeOperations.js'));
  ({ formatSnoozeTitle, formatSnoozeDescription, formatOperationCount, formatRestorationMode, formatSnoozeReason } =
    await import('../services/utils/snoozeFormatters.js'));
  SnoozeService = await import('../services/execution/SnoozeService.js');
  whole = browser.openWindow(urls('whole', 2));
  part = browser.openWindow(urls('part', 3));
});

/** Snoozes the tabs for an hour, as the dialog does */
async function snooze(tabIds) {
  const { operations } = await detectSnoozeOperations(tabIds);
  return executeSnoozeOperations({ operations, snoozeUntil: Date.now() + HOUR });
}

describe('detecting windows', () => {
  test('a window is one if all of its tabs are selected', async () => {
    const { operations, summary } = await detectSnoozeOperations([...whole.tabIds, part.tabIds[1]]);
    expect(operations).toEqual([
      { type: 'window', windowId: whole.id, windowTitle: 'whole.test (2 tabs)', tabCount: 2 },
      { type: 'tabs', tabIds: [part.tabIds[1]], tabCount: 1, sourceWindowId: part.id }
    ]);
    expect(summary).toEqual({ totalTabs: 3, windowCount: 1, individualTabCount: 1, isSingleWindow: false, isMixed: true });
  });

  test('a window is named after its active tab, or by its title if the address has no website', async () => {
    await chrome.tabs.update(whole.tabIds[1], { active: true, url: 'https://www.active.test/x' });
    expect((await detectSnoozeOperations(whole.tabIds)).operations[0].windowTitle).toBe('active.test (2 tabs)');

    await chrome.tabs.update(whole.tabIds[1], { url: '', title: 'A page without an address, but with a title' });
    expect((await detectSnoozeOperations(whole.tabIds)).operations[0].windowTitle).toBe('A page without an address, but (2 tabs)');
  });

  test.each([[null], [[]]])('nothing selected (%j) means nothing to do', async tabIds => {
    expect(await detectSnoozeOperations(tabIds)).toMatchObject({ operations: [], summary: { totalTabs: 0 } });
  });

  test('tabs that are closed by now are told apart', async () => {
    await chrome.tabs.remove(part.tabIds[0]);
    expect(await validateTabIds(part.tabIds)).toEqual({ valid: part.tabIds.slice(1), invalid: [part.tabIds[0]] });
    expect(await validateTabIds([])).toEqual({ valid: [], invalid: [] });
  });

  test('tabs that are closed by now are not counted', async () => {
    await chrome.tabs.remove(part.tabIds[0]);
    expect((await detectSnoozeOperations(part.tabIds.slice(0, 2))).summary).toMatchObject({ totalTabs: 1, individualTabCount: 1 });
  });
});

describe('snoozing', () => {
  test('closes the window and the tabs, and remembers which belong together', async () => {
    const result = await snooze([...whole.tabIds, part.tabIds[1]]);
    expect(result).toMatchObject({ success: true, errors: [], summary: { windowsSnoozed: 1, tabsSnoozed: 3, totalOperations: 2 } });
    expect(browser.view()).toMatchObject([{ id: part.id, urls: ['https://part.test/1', 'https://part.test/3'] }]);

    const snoozed = await SnoozeService.getSnoozedTabs();
    expect(snoozed.map(tab => [tab.url, tab.windowSnoozeId]).sort()).toEqual([
      ['https://part.test/2', undefined],
      ['https://whole.test/1', result.windows[0].snoozeId],
      ['https://whole.test/2', result.windows[0].snoozeId]
    ]);
  });

  test('goes on with the rest if a window is gone', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const { operations } = await detectSnoozeOperations([...whole.tabIds, part.tabIds[0]]);
    await chrome.windows.remove(whole.id);
    expect((await validateOperations(operations)).errors).toEqual([`Window ${whole.id} no longer exists`]);

    const result = await executeSnoozeOperations({ operations, snoozeUntil: Date.now() + HOUR });
    expect(result).toMatchObject({
      success: false,
      windows: [{ windowId: whole.id, success: false }],
      tabs: [{ tabIds: [part.tabIds[0]], success: true }],
      summary: { windowsSnoozed: 0, tabsSnoozed: 1 }
    });
    expect(result.errors).toHaveLength(1);
    console.error.mockRestore();
  });

  test('a time that has passed changes nothing', async () => {
    const { operations } = await detectSnoozeOperations(whole.tabIds);
    const result = await executeSnoozeOperations({ operations, snoozeUntil: Date.now() - 1000 });
    expect(result).toMatchObject({ success: false, summary: { windowsSnoozed: 0, tabsSnoozed: 0 } });
    expect(browser.view()).toHaveLength(2);
  });

  test('operations are checked before they run', async () => {
    const { operations } = await detectSnoozeOperations([...whole.tabIds, part.tabIds[0]]);
    expect(await validateOperations(operations)).toEqual({ valid: true, errors: [] });

    await chrome.tabs.remove(part.tabIds[0]);
    expect(await validateOperations(operations)).toEqual({ valid: false, errors: [`Tab ${part.tabIds[0]} no longer exists`] });
    expect((await validateOperations([])).valid).toBe(false);
    expect((await validateOperations(null)).valid).toBe(false);
  });
});

describe('what the dialog says', () => {
  const describeSelection = async tabIds => {
    const detected = await detectSnoozeOperations(tabIds);
    return [formatSnoozeTitle(detected), formatSnoozeDescription(detected), formatOperationCount(detected.summary)];
  };

  test.each([
    ['one tab', () => [part.tabIds[0]],
      ['Snooze 1 Tab', 'This will snooze 1 tab from the current window', '1 Tab']],
    ['some tabs of a window', () => part.tabIds.slice(1),
      ['Snooze 2 Tabs', 'This will snooze 2 tabs from the current window', '2 Tabs']],
    ['a window', () => whole.tabIds,
      ['Snooze Window: whole.test (2 tabs)', 'This will snooze 1 window (2 tabs)', '1 Window']],
    ['a window and tabs', () => [...whole.tabIds, part.tabIds[0]],
      [expect.stringContaining('1 Other Tab'), 'This will snooze 1 window (2 tabs) and 1 other tab', '1 Window + 1 Tab']],
    ['two windows', () => [...whole.tabIds, ...part.tabIds],
      ['Snooze 2 Windows', 'This will snooze 2 windows (5 tabs)', '2 Windows']]
  ])('%s', async (_, select, expected) => {
    expect(await describeSelection(select())).toEqual(expected);
  });

  test('every way to restore has a description', () => {
    const texts = ['original', 'current', 'new'].map(formatRestorationMode);
    expect(new Set(texts).size).toBe(3);
    expect(texts.join()).not.toContain('snooze_');
  });
});

test.each([
  ['rule: Old Articles', 'Rule: Old Articles'],
  ['quick_organize', 'Quick Organize'],
  ['manual', ''],
  ['quick_action', ''],
  ['context_menu_window_3h', ''],
  [undefined, '']
])('the reason %j is shown as "%s"', (reason, text) => {
  expect(formatSnoozeReason(reason)).toBe(text);
});

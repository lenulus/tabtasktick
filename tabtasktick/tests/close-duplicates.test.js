/**
 * Which copy of a page stays open. Runs the real services on an in-memory browser.
 * tests/e2e/close-duplicates.spec.js checks the buttons.
 */

import { jest } from '@jest/globals';
import { createFakeBrowser } from './utils/fake-browser.js';

const PAGE = 'https://a.test/1';
const DAY = 24 * 60 * 60 * 1000;

let browser, now, TabTimes, Dedup, Selection, Engine;

beforeEach(async () => {
  ['log', 'warn'].forEach(level => jest.spyOn(console, level).mockImplementation(() => {}));
  now = Date.parse('2030-01-01T12:00:00Z');
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  browser = createFakeBrowser();
  globalThis.chrome = browser.chrome;

  jest.resetModules();
  TabTimes = await import('../services/execution/TabTimeService.js');
  Dedup = await import('../services/execution/DeduplicationOrchestrator.js');
  Selection = await import('../services/selection/selectTabs.js');
  Engine = await import('../lib/engine.v2.services.js');
  await TabTimes.initialize({ saveDelayMs: 1 });
});

afterEach(() => {
  browser.removeListeners();
  TabTimes.reset();
  jest.restoreAllMocks();
});

const openWindow = () => browser.openWindow([`https://other.test/${now}`], { focused: true }).id;

/** Opens copies of a page, a day apart, and returns their IDs */
async function openCopies(count, { url = PAGE, windowId = openWindow() } = {}) {
  const ids = [];
  for (let i = 0; i < count; i++) {
    ids.push((await chrome.tabs.create({ windowId, url })).id);
    now += DAY;
  }
  return ids;
}

const openTabs = async (url = PAGE) => (await chrome.tabs.query({})).filter(tab => tab.url === url).map(tab => tab.id);
const update = (id, changes) => chrome.tabs.update(id, changes);

describe('"Close Duplicates"', () => {
  const closeDuplicates = (options = {}) => Dedup.deduplicate({ strategy: 'preferred', protectPinned: true, ...options });

  test('keeps the oldest copy', async () => {
    const [oldest] = await openCopies(3);
    await closeDuplicates();
    expect(await openTabs()).toEqual([oldest]);
  });

  test('keeps the oldest copy also if it was suspended, which gives it a new ID', async () => {
    const [oldest] = await openCopies(2);
    const { id } = await chrome.tabs.discard(oldest);
    await closeDuplicates();
    expect(await openTabs()).toEqual([id]);
  });

  test('keeps the copy that the user is looking at', async () => {
    const [, , newest] = await openCopies(3);
    await update(newest, { active: true });
    await closeDuplicates();
    expect(await openTabs()).toEqual([newest]);
  });

  test('prefers the active tab of the window that is used', async () => {
    const other = browser.openWindow([PAGE]);
    const [current] = await openCopies(1);
    await update(other.tabIds[0], { active: true });
    await update(current, { active: true });
    await closeDuplicates();
    expect(await openTabs()).toEqual([current]);
  });

  test('keeps a pinned copy rather than the one that the user is looking at', async () => {
    const [, active, pinned] = await openCopies(3);
    await update(active, { active: true });
    await update(pinned, { pinned: true });
    await closeDuplicates();
    expect(await openTabs()).toEqual([pinned]);
  });

  test('never closes pinned copies if they are protected', async () => {
    const [first, second] = await openCopies(3);
    await update(first, { pinned: true });
    await update(second, { pinned: true });
    await closeDuplicates();
    expect(await openTabs()).toEqual([first, second]);

    await closeDuplicates({ protectPinned: false });
    expect(await openTabs()).toEqual([first]);
  });

  test('in one window leaves copies in other windows alone', async () => {
    const other = browser.openWindow([PAGE]);
    const windowId = openWindow();
    const [oldest] = await openCopies(2, { windowId });
    await closeDuplicates({ scope: 'window', windowId });
    expect(await openTabs()).toEqual([...other.tabIds, oldest]);
  });

  test('closes as many tabs as the statistics say', async () => {
    const [first, second] = await openCopies(4);
    await openCopies(2, { url: 'https://b.test/' });
    await update(first, { pinned: true });
    await update(second, { pinned: true });

    for (const protectPinned of [true, false]) {
      const { duplicates } = await Selection.getTabStatistics({ protectPinned });
      expect(await closeDuplicates({ protectPinned, dryRun: true })).toHaveLength(duplicates);
      expect(duplicates).toBe(protectPinned ? 3 : 4);
    }
  });
});

describe('a rule with "Is Duplicate" and "Close"', () => {
  const isDuplicate = { subject: 'duplicate', operator: 'is', value: true };

  async function run(when, { then = [{ type: 'close' }], flags, ...options } = {}) {
    const creationTimes = await TabTimes.getCreationTimes();
    const tabs = (await chrome.tabs.query({})).map(tab => ({ ...tab, createdAt: creationTimes.get(tab.id) }));
    const windows = await chrome.windows.getAll();
    const rule = { id: 'r', name: 'r', enabled: true, when, then, flags };
    const { rules: [result] } = await Engine.runRules([rule], { tabs, windows, chrome }, options);
    return result?.actions.filter(action => action.success).map(action => action.tabId) ?? [];
  }

  test('leaves one copy of each page open', async () => {
    const [oldest] = await openCopies(3);
    const [other] = await openCopies(2, { url: 'https://b.test/' });
    await run({ all: [isDuplicate] });
    expect(await openTabs()).toEqual([oldest]);
    expect(await openTabs('https://b.test/')).toEqual([other]);
  });

  test('leaves the copy open that the user is looking at, also while a popup has the focus', async () => {
    const other = browser.openWindow([PAGE]);
    const [, newest] = await openCopies(2);
    await update(other.tabIds[0], { active: true });
    await update(newest, { active: true });
    const windows = await chrome.windows.getAll();
    chrome.windows.getAll = async () => windows.map(window => ({ ...window, focused: false }));
    await run({ all: [isDuplicate] });
    expect(await openTabs()).toEqual([newest]);
  });

  test('says beforehand which tabs it would close', async () => {
    const [oldest, ...others] = await openCopies(3);
    expect(await run({ all: [isDuplicate] }, { dryRun: true })).toEqual(others);
    expect(await openTabs()).toEqual([oldest, ...others]);
  });

  test('closes every tab that it matches if another copy stays open', async () => {
    const [first, second, third] = await openCopies(3);
    await run({ all: [isDuplicate, { subject: 'age', operator: 'gt', value: '36h' }] });
    expect(await openTabs()).toEqual([third]);

    const [fourth] = await openCopies(1);
    await update(third, { pinned: true });
    await run({ all: [isDuplicate] }, { flags: { skipPinned: true } });
    expect(await openTabs()).toEqual([third]);
    expect([first, second, fourth]).not.toContain(third);
  });

  test('closes the last copy if the rule matches it anyway', async () => {
    const [, , newest] = await openCopies(3);
    const isOld = { subject: 'age', operator: 'gt', value: '36h' };
    await run({ any: [isDuplicate, isOld] });
    expect(await openTabs()).toEqual([newest]); // The others are old

    now += 2 * DAY;
    await openCopies(1);
    now += 2 * DAY;
    await run({ any: [isDuplicate, isOld] });
    expect(await openTabs()).toEqual([]);
  });

  test('does not change what other rules and actions do', async () => {
    const copies = await openCopies(2);
    expect(await run({ all: [isDuplicate] }, { then: [{ type: 'mute' }], dryRun: true })).toEqual(copies);
    expect(await run({ all: [isDuplicate] }, { then: [{ type: 'close-duplicates', keep: 'none' }], dryRun: true })).toEqual(copies);
    await run({ all: [{ subject: 'url', operator: 'contains', value: 'a.test' }] });
    expect(await openTabs()).toEqual([]);
  });
});

describe('when the copy in front of the user is closed', () => {
  const run = options => Dedup.deduplicate({ scope: 'global', strategy: 'oldest', ...options });
  const inFront = async () => {
    const { id, focused } = await chrome.windows.getLastFocused();
    const [active] = await chrome.tabs.query({ windowId: id, active: true });
    return { windowId: focused ? id : null, tabId: active?.id };
  };

  /** The oldest copy is in the background window, the user is looking at the other one */
  async function openInTwoWindows() {
    const before = openWindow();
    const [stays] = await openCopies(1, { windowId: before });
    const current = openWindow();
    const [closes] = await openCopies(1, { windowId: current });
    await update(closes, { active: true });
    return { before, stays, current, closes };
  }

  test('the one that stays in the same window is shown, and not the tab beside it', async () => {
    const windowId = openWindow();
    const [stays] = await openCopies(1, { windowId });
    await chrome.tabs.create({ windowId, url: 'https://between.test/' });
    const [closes] = await openCopies(1, { windowId });
    await openInTwoWindows();
    await chrome.windows.update(windowId, { focused: true });
    await update(closes, { active: true });

    await run({ scope: 'per-window' });
    expect(await inFront()).toEqual({ windowId, tabId: stays });
  });

  test('the one that stays in another window is shown there', async () => {
    const { before, stays, closes } = await openInTwoWindows();
    await run({ dryRun: true });
    expect((await inFront()).tabId).toBe(closes);

    await run();
    expect(await inFront()).toEqual({ windowId: before, tabId: stays });
  });

  test('no window comes to the front while the user works in another program', async () => {
    const { before, stays } = await openInTwoWindows();
    for (const { id } of await chrome.windows.getAll()) await chrome.windows.update(id, { focused: false });

    await run();
    expect((await inFront()).windowId).toBe(null);
    expect(await chrome.tabs.query({ windowId: before, active: true })).not.toContainEqual(expect.objectContaining({ id: stays }));
  });

  test('nothing is shown for a copy that is open in a window in the background', async () => {
    const { closes } = await openInTwoWindows();
    const reading = openWindow();
    const [{ id }] = await chrome.tabs.query({ windowId: reading });
    await update(id, { active: true });

    await run();
    expect(await openTabs()).not.toContain(closes);
    expect(await inFront()).toEqual({ windowId: reading, tabId: id });
  });

  test('the copies are closed even if the other window cannot be shown', async () => {
    const { stays } = await openInTwoWindows();
    jest.spyOn(console, 'error').mockImplementation(() => {});
    chrome.windows.update = async () => { throw new Error('No window'); };

    await run();
    expect(await openTabs()).toEqual([stays]);
  });

  test('nothing is shown if no copy stays', async () => {
    const { current } = await openInTwoWindows();
    await run({ strategy: 'none' });
    expect(await openTabs()).toEqual([]);
    expect((await inFront()).windowId).toBe(current);
  });
});

test('a tab that is only waiting for an answer to "Leave site?" does not count as a copy', async () => {
  const [first, second] = await openCopies(2);
  const openIds = async () => (await chrome.tabs.query({})).filter(tab => tab.url === PAGE).map(tab => tab.id);
  const remove = chrome.tabs.remove;
  let answer;
  chrome.tabs.remove = async id => {
    if (id === second) await new Promise(resolve => { answer = resolve; });
    return remove(id);
  };

  const waiting = Dedup.deduplicate({ strategy: 'oldest' });
  while (!answer) await new Promise(resolve => setTimeout(resolve, 0));
  expect(await Dedup.deduplicate({ strategy: 'newest' })).toEqual([]);

  answer(); // Leave
  await waiting;
  expect(await openIds()).toEqual([first]);
});

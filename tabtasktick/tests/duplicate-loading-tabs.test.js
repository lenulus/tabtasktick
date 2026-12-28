/**
 * Tabs that are still on their way to a page look alike (no URL yet, or the same page they are
 * leaving) without being duplicates of each other.
 */

import { runRules } from '../lib/engine.v2.services.js';
import { deduplicate } from '../services/execution/DeduplicationOrchestrator.js';
import { findDuplicates, getTabStatistics, selectTabs } from '../services/selection/selectTabs.js';
import { chromeMock, resetChromeMocks } from './utils/chrome-mock.js';
import { createTab } from './utils/tab-factory.js';

const createLoadingTabs = () => [
  createTab({ id: 1, url: '', title: '', pendingUrl: 'https://slow.com/1', status: 'loading' }),
  createTab({ id: 2, url: '', title: '', pendingUrl: 'https://slow.com/2', status: 'loading' }),
  createTab({ id: 3, url: 'chrome://newtab/', title: 'New Tab', pendingUrl: 'https://slow.com/3', status: 'loading' }),
  createTab({ id: 4, url: 'chrome://newtab/', title: 'New Tab', pendingUrl: 'https://slow.com/4', status: 'loading' })
];

const createLoadedDuplicates = () => [
  createTab({ id: 5, url: 'https://example.com/' }),
  createTab({ id: 6, url: 'https://example.com/', pendingUrl: 'https://example.com/', status: 'loading' }) // Reloading
];

const rule = {
  id: 'dupes', name: 'Close duplicates', enabled: true,
  when: { all: [{ subject: 'duplicate', operator: 'is', value: true }] }
};

let tabs;

beforeEach(() => {
  global.chrome = chromeMock;
  resetChromeMocks();
  tabs = [...createLoadingTabs(), ...createLoadedDuplicates()];
  chromeMock.tabs.remove.mockResolvedValue(undefined);
  chromeMock.tabs.query.mockImplementation(async () => tabs);
  chromeMock.windows.getAll.mockResolvedValue([{ id: 1 }]);
  chromeMock.tabGroups.query.mockResolvedValue([]);
});

const closedTabs = () => chromeMock.tabs.remove.mock.calls.flat(2);

test.each(['global', 'per-window'])('closing duplicates (%s) leaves loading tabs alone', async scope => {
  await deduplicate({ scope });
  expect(closedTabs()).toEqual([6]);
});

test('closing duplicates in one window leaves loading tabs alone', async () => {
  await deduplicate({ scope: 'window', windowId: 1 });
  expect(closedTabs()).toEqual([6]);
});

test('a rule that closes duplicates leaves loading tabs alone', async () => {
  await runRules([{ ...rule, then: [{ type: 'close-duplicates', keep: 'oldest' }] }], { tabs, windows: [] });
  expect(closedTabs()).toEqual([6]);
});

test('a "close-duplicates" action on all tabs leaves loading tabs alone', async () => {
  await runRules([{ ...rule, when: { all: [] }, then: [{ action: 'close-duplicates' }] }], { tabs, windows: [] });
  expect(closedTabs()).toEqual([6]);
});

test('loading tabs are not counted or selected as duplicates', async () => {
  expect((await getTabStatistics()).duplicates).toBe(1);
  expect((await selectTabs({ duplicates: true })).map(tab => tab.id)).toEqual([5, 6]);
  expect([...findDuplicates(tabs).values()].map(group => group.map(tab => tab.id))).toEqual([[5, 6]]);
});

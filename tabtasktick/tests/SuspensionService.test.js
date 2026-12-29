import { suspendTabs, canSuspend } from '../services/execution/SuspensionService.js';
import { createFakeBrowser, urls } from './utils/fake-browser.js';

let browser, plain, pinned, active, audible;

beforeEach(async () => {
  browser = createFakeBrowser();
  globalThis.chrome = browser.chrome;
  ({ tabIds: [plain, pinned, active, audible] } = browser.openWindow(urls('a', 4)));
  await chrome.tabs.update(pinned, { pinned: true });
  await chrome.tabs.update(active, { active: true });
  await chrome.tabs.update(audible, { audible: true });
});

const discardedUrls = async () => (await chrome.tabs.query({ discarded: true })).map(tab => tab.url);

test('leaves pinned, active and audible tabs alone', async () => {
  expect(await suspendTabs([plain, pinned, active, audible]))
    .toEqual({ suspended: [plain], skipped: [pinned, active, audible], errors: [] });
  expect(await discardedUrls()).toEqual(['https://a.test/1']);
});

test.each([
  ['includePinned', () => pinned, 'https://a.test/2'],
  ['includeActive', () => active, 'https://a.test/3'],
  ['includeAudible', () => audible, 'https://a.test/4']
])('%s suspends these as well, and no others', async (option, getTabId, url) => {
  const { suspended } = await suspendTabs([pinned, active, audible], { [option]: true });
  expect(suspended).toEqual([getTabId()]);
  expect(await discardedUrls()).toEqual([url]);
});

test('a tab that is suspended already is skipped', async () => {
  const { id } = await chrome.tabs.discard(plain);
  expect(await suspendTabs([id])).toEqual({ suspended: [], skipped: [id], errors: [] });
});

test('a tab that is gone is reported and does not stop the others', async () => {
  await chrome.tabs.remove(pinned);
  const { suspended, errors } = await suspendTabs([pinned, plain]);
  expect(suspended).toEqual([plain]);
  expect(errors).toEqual([{ tabId: pinned, error: expect.stringContaining(String(pinned)) }]);
});

test('canSuspend says the same in advance', async () => {
  const tabs = await chrome.tabs.query({});
  expect(tabs.filter(tab => canSuspend(tab)).map(tab => tab.id)).toEqual([plain]);
  expect(tabs.every(tab => canSuspend(tab, { includePinned: true, includeActive: true, includeAudible: true }))).toBe(true);
});

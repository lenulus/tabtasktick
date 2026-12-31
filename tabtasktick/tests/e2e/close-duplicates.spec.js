/**
 * Closing duplicates with real tabs: which pages are copies, and which copy stays. The details are
 * covered in tests/same-page.test.js and tests/close-duplicates.test.js.
 */

import { test, expect } from './fixtures/extension.js';
import { openExtensionPage, send, startWebsite } from './fixtures/pages.js';

let site;

test.beforeAll(async () => {
  site = await startWebsite();
});

test.afterAll(() => site.stop());

test.describe('Close duplicates', () => {
  test.afterEach(async ({ testPage }) => {
    await send(testPage, { action: 'updateRules', rules: [] });
    await testPage.evaluate(async prefix => {
      const tabs = await chrome.tabs.query({});
      await chrome.tabs.remove(tabs.filter(tab => tab.url.startsWith(prefix)).map(tab => tab.id));
    }, site.base);
  });

  /** Opens a tab, waits for its page, and returns its ID */
  const openTab = (page, path, options = {}) => page.evaluate(async properties => {
    const { id } = await chrome.tabs.create({ active: false, ...properties });
    while ((await chrome.tabs.get(id)).status !== 'complete') {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    return id;
  }, { url: site.base + path, ...options });

  /** IDs of the open tabs of the website, in the order in which they were opened */
  const openTabs = page => page.evaluate(async prefix => {
    const tabs = await chrome.tabs.query({});
    return tabs.filter(tab => tab.url.startsWith(prefix)).map(tab => tab.id).sort((a, b) => a - b);
  }, site.base);

  test('the popup closes as many tabs as it says, and only copies', async ({ testPage, context, extensionId }) => {
    const different = [];
    for (const path of ['/item?id=1', '/item?id=2', '/app#/inbox', '/app#/sent', '/list?page=1', '/list?page=2']) {
      different.push(await openTab(testPage, path));
    }
    const popup = await openExtensionPage(context, extensionId, 'popup/popup.html');
    await expect(popup.locator('#totalTabs')).not.toHaveText('0');
    await expect(popup.locator('#duplicates')).toHaveText('0');

    await openTab(testPage, '/item?id=1&utm_source=newsletter');
    await openTab(testPage, '/item?id=2#comments');
    const pinned = await openTab(testPage, '/pinned', { pinned: true });
    await openTab(testPage, '/pinned');
    await popup.reload();
    await expect(popup.locator('#duplicates')).toHaveText('3');

    await popup.click('#closeDuplicates');
    await expect.poll(() => openTabs(testPage)).toEqual([...different, pinned]);
    await expect(popup.locator('#duplicates')).toHaveText('0');
    await popup.close();
  });

  test('the copy that the user is looking at stays, or else the oldest, also if it was suspended', async ({ testPage }) => {
    await openTab(testPage, '/read');
    const active = await openTab(testPage, '/read', { active: true });
    const old = await openTab(testPage, '/old');
    await testPage.waitForTimeout(50);
    await openTab(testPage, '/old');
    const suspended = await testPage.evaluate(async id => (await chrome.tabs.discard(id)).id, old);

    expect(await send(testPage, { action: 'closeDuplicates' })).toMatchObject({ closedCount: 2 });
    expect(await openTabs(testPage)).toEqual([active, suspended].sort((a, b) => a - b));
  });

  test('the context menu only closes copies in its window, and no pinned ones', async ({ testPage, serviceWorkerPage }) => {
    const windowId = await testPage.evaluate(async () => (await chrome.windows.create({ focused: false })).id);
    const elsewhere = await openTab(testPage, '/menu');
    await openTab(testPage, '/menu', { windowId });
    const pinned = [
      await openTab(testPage, '/menu', { windowId, pinned: true }),
      await openTab(testPage, '/menu', { windowId, pinned: true })
    ];
    await serviceWorkerPage.evaluate(async tabId => {
      chrome.contextMenus.onClicked.dispatch({ menuItemId: 'dedupe-window' }, await chrome.tabs.get(tabId));
    }, pinned[0]);
    await expect.poll(() => openTabs(testPage)).toEqual([elsewhere, ...pinned]);
    await testPage.evaluate(id => chrome.windows.remove(id), windowId);
  });

  test('a rule that closes duplicates leaves one copy, as its preview says', async ({ testPage }) => {
    const rule = {
      id: 'dupes', name: 'dupes', enabled: true, trigger: { type: 'manual' }, then: [{ type: 'close' }],
      when: { all: [{ subject: 'duplicate', operator: 'is', value: true }] }
    };
    await send(testPage, { action: 'updateRules', rules: [rule] });
    const first = await openTab(testPage, '/rule');
    const others = [await openTab(testPage, '/rule'), await openTab(testPage, '/rule')];

    const preview = await send(testPage, { action: 'previewRule', ruleId: 'dupes' });
    expect(JSON.stringify(preview)).toContain(`"id":${others[0]}`);
    expect(JSON.stringify(preview)).not.toContain(`"id":${first}`);

    await send(testPage, { action: 'executeRule', ruleId: 'dupes' });
    expect(await openTabs(testPage)).toEqual([first]);
  });
});

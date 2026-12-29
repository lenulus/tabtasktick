/**
 * The recorder for problems that are hard to diagnose keeps what the background writes to the console,
 * also after Chrome has stopped it. The details are covered in tests/console-capture.test.js.
 */

import { test, expect } from './fixtures/extension.js';
import { send, stopWorker } from './fixtures/pages.js';

const START = 'Background service worker loaded';

async function countStarts(page) {
  const { logs } = await send(page, { action: 'getConsoleLogs' });
  return logs.filter(({ message }) => message.startsWith(START)).length;
}

test('messages of the background are recorded, also those that are hidden, and survive its end', async ({ testPage }) => {
  await testPage.waitForTimeout(500); // Until the settings are loaded, which hides most messages
  await testPage.evaluate(() => chrome.storage.local.set({ developerMode: false }));
  const before = await countStarts(testPage);
  expect(before).toBeGreaterThanOrEqual(1);
  await testPage.waitForTimeout(1500); // Until it is stored

  await stopWorker(testPage);

  await expect.poll(() => countStarts(testPage)).toBe(before + 1);
  const { logs } = await send(testPage, { action: 'getConsoleLogs' });
  expect(logs.find(({ message }) => message.startsWith(START)).source).toMatch(/^background-integrated\.js:\d+$/);
  // The recorder used to end as soon as the settings were loaded
  expect(logs.at(-1).message.startsWith(START)).toBe(false);
});

test('"Copy All Logs" and "Copy Debug Info" have them', async ({ page, extensionId, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const readCopied = () => page.evaluate(() => navigator.clipboard.readText());

  await page.goto(`chrome-extension://${extensionId}/test-panel/test-panel.html`);
  await page.click('#copyAllLogs');
  await expect(page.locator('#copyAllLogs')).toHaveText('Copied!');
  expect(await readCopied()).toMatch(new RegExp(`CONSOLE LOGS \\(Background\\):[^]*${START}`));

  await page.evaluate(() => chrome.storage.local.set({ developerMode: true }));
  await page.goto(`chrome-extension://${extensionId}/popup/popup.html`);
  await page.click('#debugBtn');
  await expect.poll(readCopied).toContain('recentBackgroundLogs');
  const { diagnostics } = JSON.parse(await readCopied());
  expect(diagnostics.recentBackgroundLogs.some(({ message }) => message.startsWith(START))).toBe(true);
});

/**
 * Scheduled backups in a real browser. Chrome stops the background service worker after about
 * 30 seconds, so nearly every scheduled backup starts in a worker that has just been started
 * by the alarm. The schedule itself is covered in tests/scheduled-backups.test.js.
 */

import fs from 'fs';
import { test, expect } from './fixtures/extension.js';

/** Starts the background service worker if needed and waits until it answers. */
const wakeWorker = (page) => page.evaluate(() => chrome.runtime.sendMessage({ action: 'getScheduledExportConfig' }));

/** Stops the background service worker, as Chrome does when it is idle. */
async function stopWorker(page) {
  // Stopping it while Chrome is still installing the extension would leave it dead for good
  await wakeWorker(page);
  const session = await page.context().newCDPSession(page);
  await session.send('ServiceWorker.enable');
  await session.send('ServiceWorker.stopAllWorkers');
  await session.detach();
}

test.describe('Scheduled backups', () => {
  test('a backup by a freshly started worker has all rules, settings and statistics', async ({ testPage }) => {
    // The bug this guards against is a race, so try several times
    for (let run = 0; run < 5; run++) {
      await testPage.evaluate(async () => {
        await chrome.storage.local.set({
          rules: [1, 2, 3].map(i => ({ id: `r${i}`, name: `Rule ${i}`, enabled: false, when: { all: [] }, then: [] })),
          settings: { maxTabsWarning: 777 },
          statistics: { tabsClosed: 500 },
          backup_history: [],
          scheduled_export_config: { enabled: true, frequency: 'daily', time: '02:00', retention: 50, nextRun: Date.now() }
        });
        await chrome.alarms.create('scheduled_backup', { when: Date.now() + 1000 });
      });
      await stopWorker(testPage);

      const readHistory = () => testPage.evaluate(async () => (await chrome.storage.local.get('backup_history')).backup_history);
      await expect.poll(async () => (await readHistory()).length, { timeout: 15000 }).toBe(1);

      const [{ downloadId, automatic }] = await readHistory();
      const [download] = await testPage.evaluate(id => chrome.downloads.search({ id }), downloadId);
      const { extensionData } = JSON.parse(fs.readFileSync(download.filename, 'utf8'));
      expect(automatic).toBe(true);
      expect(extensionData.rules).toHaveLength(3);
      expect(extensionData.settings.maxTabsWarning).toBe(777);
      expect(extensionData.statistics.tabsClosed).toBe(500);
    }
  });

  test('starting the worker rebuilds a lost alarm and never moves the backup', async ({ testPage }) => {
    await testPage.evaluate(() => chrome.runtime.sendMessage({
      action: 'enableScheduledExports',
      config: { frequency: 'weekly', time: '02:00', retention: 5 }
    }));
    const readAlarm = () => testPage.evaluate(async () => (await chrome.alarms.get('scheduled_backup'))?.scheduledTime);
    const due = await readAlarm();

    for (const lost of [false, true]) {
      if (lost) await testPage.evaluate(() => chrome.alarms.clearAll()); // As an extension update does
      await stopWorker(testPage);
      await wakeWorker(testPage);
      expect(await readAlarm()).toBe(due);
    }

    await testPage.evaluate(() => chrome.runtime.sendMessage({ action: 'disableScheduledExports' }));
    expect(await readAlarm()).toBeUndefined();
  });
});

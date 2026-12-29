/**
 * Scheduled backups in a real browser. Chrome stops the background service worker after about
 * 30 seconds, so nearly every scheduled backup starts in a worker that has just been started
 * by the alarm. The schedule itself is covered in tests/scheduled-backups.test.js.
 */

import fs from 'fs';
import http from 'http';
import { test, expect } from './fixtures/extension.js';
import { openDashboard, stopWorker } from './fixtures/pages.js';

/** Starts the background service worker if needed and waits until it answers. */
const wakeWorker = (page) => page.evaluate(() => chrome.runtime.sendMessage({ action: 'getScheduledExportConfig' }));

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

  test('a backup counts once its file is saved, also if the worker has been stopped meanwhile', async ({ testPage, context, extensionId }) => {
    // Playwright answers save dialogs itself. A server that takes its time looks the same to the extension
    let finish;
    const server = http.createServer((request, response) => {
      response.setHeader('content-type', 'application/json');
      response.write('{');
      finish = () => response.end('}');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

    await testPage.evaluate(async url => {
      const downloadId = await chrome.downloads.download({ url, filename: 'late.json' });
      const nextRun = Date.now() - 60000;
      await chrome.storage.local.set({
        backup_history: [],
        scheduled_export_config: {
          enabled: true, frequency: 'hourly', retention: 5, nextRun,
          pendingBackup: { downloadId, timestamp: nextRun, filename: 'late.json', size: 2, tabCount: 3, windowCount: 1, automatic: true, due: nextRun }
        }
      });
    }, `http://127.0.0.1:${server.address().port}/late.json`);
    await expect.poll(() => typeof finish).toBe('function');
    await stopWorker(testPage);

    const dashboard = await openDashboard(context, extensionId, 'export-import');
    await expect(dashboard.locator('#nextBackupTime')).toContainText('Chrome is asking you where to save a backup');
    await expect(dashboard.locator('.backup-item')).toHaveCount(0);

    finish();

    await expect(dashboard.locator('.backup-item')).toHaveCount(1);
    await expect(dashboard.locator('.backup-item')).toContainText('3 tabs');
    await expect(dashboard.locator('#nextBackupTime')).toContainText('Next backup in 5');
    const { scheduled_export_config: config, backup_history: history } = await testPage.evaluate(() => chrome.storage.local.get());
    expect(config).toMatchObject({ pendingBackup: null, lastError: null });
    expect(history).toHaveLength(1);

    await testPage.evaluate(() => chrome.runtime.sendMessage({ action: 'disableScheduledExports' }));
    await dashboard.close();
    server.close();
  });
});

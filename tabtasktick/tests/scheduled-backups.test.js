/**
 * Scheduled backups must run when the user asked for them, whatever Chrome does to the
 * service worker and its alarms. These tests run the schedule on a stateful fake browser,
 * with a fresh worker for every alarm as in real use, and look at the files that are saved.
 */

import 'fake-indexeddb/auto';
import { jest } from '@jest/globals';
import { createFakeBrowser, urls } from './utils/fake-browser.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const originalChrome = global.chrome;

let browser;
let ScheduledExportService;
let SnoozeService;
let backupTimes; // When each file was saved, or the dialog for it opened
let handling; // What the worker does about changed downloads

const context = async () => ({
  state: { rules: [{ id: 'r1', name: 'Rule' }], settings: { theme: 'dark' }, statistics: { tabsClosed: 7 } }
});

/** Loads the services as a fresh service worker would: no state in memory, storage intact. */
async function startWorker() {
  jest.resetModules();
  browser.removeListeners();
  ScheduledExportService = await import('../services/execution/ScheduledExportService.js');
  SnoozeService = await import('../services/execution/SnoozeService.js');
  browser.chrome.downloads.onChanged.addListener(delta => handling.push(ScheduledExportService.handleDownloadChanged(delta)));
}

/** Waits until the worker has dealt with what just happened. */
const settle = () => Promise.all(handling);

const config = () => browser.storage.scheduled_export_config;
const history = () => browser.storage.backup_history || [];
const nextAlarm = () => browser.alarms.get('scheduled_backup')?.scheduledTime;
const local = (...args) => new Date(...args).getTime();

/** Moves the clock, firing each alarm that comes due on a freshly started worker. */
async function advance(ms) {
  const end = Date.now() + ms;
  for (;;) {
    const due = [...browser.alarms.values()]
      .filter(alarm => alarm.scheduledTime <= end)
      .sort((a, b) => a.scheduledTime - b.scheduledTime)[0];
    if (!due) break;

    jest.setSystemTime(Math.max(Date.now(), due.scheduledTime));
    if (due.periodInMinutes) {
      browser.alarms.get(due.name).scheduledTime = Date.now() + due.periodInMinutes * MINUTE;
    } else {
      browser.alarms.delete(due.name);
    }
    await startWorker();
    const starting = ScheduledExportService.initialize();
    await ScheduledExportService.handleAlarm({ ...due }, context);
    await starting;
  }
  jest.setSystemTime(end);
}

beforeEach(async () => {
  jest.useFakeTimers({ now: local(2026, 0, 7, 14, 30), doNotFake: ['setTimeout', 'setImmediate', 'nextTick', 'queueMicrotask'] }); // A Wednesday
  ['log', 'warn', 'error'].forEach(level => jest.spyOn(console, level).mockImplementation(() => {}));
  const { setTimeout } = global;
  jest.spyOn(global, 'setTimeout').mockImplementation(callback => setTimeout(callback, 0)); // No real waiting
  browser = createFakeBrowser();
  global.chrome = browser.chrome;
  backupTimes = [];
  handling = [];
  const { download } = browser.chrome.downloads;
  browser.chrome.downloads.download = (options) => { backupTimes.push(Date.now()); return download(options); };
  browser.openWindow(urls('a', 3));
  await startWorker();
});

afterEach(() => {
  global.chrome = originalChrome;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('schedule', () => {
  test('weekly backups run every week on the same weekday and time', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'weekly', time: '02:00' });

    await advance(30 * DAY);

    expect(backupTimes).toEqual([14, 21, 28, 35].map(day => local(2026, 0, day, 2)));
  });

  test('a weekly backup later today runs today first', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'weekly', time: '16:00' });

    await advance(8 * DAY);

    expect(backupTimes).toEqual([local(2026, 0, 7, 16), local(2026, 0, 14, 16)]);
  });

  test('hourly backups run every hour and ignore the time of day', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'hourly', time: '23:00' });

    await advance(DAY);

    expect(backupTimes).toHaveLength(24);
    expect(backupTimes[0]).toBe(local(2026, 0, 7, 15, 30));
  });

  test.each([
    ['forward', local(2026, 2, 1, 14, 30)], // US: 8 March, Europe: 29 March
    ['back', local(2026, 9, 10, 14, 30)] // Europe: 25 October, US: 1 November
  ])('daily backups keep their local time when the clocks go %s', async (_, start) => {
    jest.setSystemTime(start);
    await ScheduledExportService.enableScheduledExports({ frequency: 'daily', time: '02:30' });

    await advance(35 * DAY);

    expect(backupTimes).toHaveLength(35);
    const offSchedule = backupTimes.map(time => new Date(time)).filter(date => date.getHours() !== 2 || date.getMinutes() !== 30);
    expect(offSchedule.length).toBeLessThanOrEqual(1); // 02:30 does not exist on the night the clocks go forward
  });

  test('restarting the worker never moves the next backup', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'weekly', time: '02:00' });
    const due = nextAlarm();

    for (let day = 0; day < 6; day++) {
      jest.setSystemTime(Date.now() + DAY);
      await startWorker();
      await ScheduledExportService.initialize();
    }

    expect(nextAlarm()).toBe(due);
  });

  test('without a time, backups run at the time they were enabled', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'daily', time: null });

    expect(nextAlarm()).toBe(local(2026, 0, 8, 14, 30));
    expect((await ScheduledExportService.getScheduledExportConfig()).time).toBe('14:30');
  });

  test('changing the settings reschedules and keeps the last run', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'daily', time: '02:00' });
    await advance(DAY);
    const { lastRun } = config();

    await ScheduledExportService.enableScheduledExports({ frequency: 'daily', time: '18:00' });

    expect(nextAlarm()).toBe(local(2026, 0, 8, 18));
    expect(config().lastRun).toBe(lastRun);
  });

  test('disabling stops backups and keeps the history', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'daily', time: '02:00' });
    await advance(DAY);

    await ScheduledExportService.disableScheduledExports();
    await advance(5 * DAY);

    expect(backupTimes).toHaveLength(1);
    expect(browser.alarms.size).toBe(0);
    expect(history()).toHaveLength(1);
  });

  test('alarms for a disabled schedule or for something else do nothing', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'daily', time: '02:00' });
    const scheduledTime = nextAlarm();
    jest.setSystemTime(scheduledTime);
    await ScheduledExportService.handleAlarm({ name: 'snooze_next_wake', scheduledTime }, context);
    await ScheduledExportService.disableScheduledExports();
    await ScheduledExportService.handleAlarm({ name: 'scheduled_backup', scheduledTime }, context);

    expect(backupTimes).toEqual([]);
    expect(browser.alarms.size).toBe(0);
  });

  test('rejects an unknown frequency', async () => {
    await expect(ScheduledExportService.enableScheduledExports({ frequency: 'monthly' })).rejects.toThrow('monthly');
    expect(config()).toBeUndefined();
  });
});

describe('lost alarms and missed backups', () => {
  test('the alarm is rebuilt after an extension update', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'weekly', time: '02:00' });
    const due = nextAlarm();
    browser.alarms.clear(); // What an extension update does

    jest.setSystemTime(Date.now() + 2 * DAY);
    await startWorker();
    await ScheduledExportService.initialize();

    expect(nextAlarm()).toBe(due);
  });

  test('a backup missed while Chrome was closed runs once, after the session is back', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'daily', time: '02:00' });
    browser.alarms.clear();
    jest.setSystemTime(local(2026, 0, 12, 9)); // Closed for days

    await startWorker();
    await ScheduledExportService.initialize();
    expect(nextAlarm()).toBe(Date.now() + MINUTE);
    await advance(HOUR);

    expect(backupTimes).toEqual([local(2026, 0, 12, 9, 1)]);
    expect(nextAlarm()).toBe(local(2026, 0, 13, 2));
  });

  test('a backup interrupted by the worker stopping runs again', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'daily', time: '02:00' });
    jest.setSystemTime(local(2026, 0, 8, 2));
    browser.alarms.clear(); // Fired, but the worker stopped before it finished

    await startWorker();
    await ScheduledExportService.initialize();
    await advance(5 * MINUTE);

    expect(history()).toHaveLength(1);
  });

  test('a late catch-up does not move a weekly backup to another weekday', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'weekly', time: '02:00' });
    browser.alarms.clear();
    jest.setSystemTime(local(2026, 0, 16, 9)); // Due on the 14th

    await startWorker();
    await ScheduledExportService.initialize();
    await advance(HOUR);

    expect(nextAlarm()).toBe(local(2026, 0, 21, 2));
  });

  test('two alarms at once make one backup', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'daily', time: '02:00' });
    jest.setSystemTime(local(2026, 0, 8, 2));
    const alarm = { name: 'scheduled_backup', scheduledTime: Date.now() };

    await Promise.all([
      ScheduledExportService.handleAlarm(alarm, context),
      ScheduledExportService.handleAlarm(alarm, context)
    ]);
    await ScheduledExportService.handleAlarm(alarm, context);

    expect(browser.savedFiles()).toHaveLength(1);
  });

  test('an alarm that fires slightly early still counts as that run', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'daily', time: '02:00' });
    const due = nextAlarm();
    jest.setSystemTime(due - 40);

    await ScheduledExportService.handleAlarm({ name: 'scheduled_backup', scheduledTime: due }, context);

    expect(browser.savedFiles()).toHaveLength(1);
    expect(nextAlarm()).toBe(local(2026, 0, 9, 2));
  });
});

describe('settings saved by earlier versions', () => {
  test('a weekly schedule continues from the last backup', async () => {
    browser.storage = {
      scheduled_export_config: { enabled: true, frequency: 'weekly', time: '02:00', retention: 5, lastRun: local(2026, 0, 5, 12) }
    };

    await ScheduledExportService.initialize();

    expect(nextAlarm()).toBe(local(2026, 0, 12, 2));
  });

  test('a schedule that never ran catches up', async () => {
    browser.storage = {
      scheduled_export_config: { enabled: true, frequency: 'weekly', time: null, retention: 5, lastRun: local(2025, 9, 1, 12) }
    };

    await ScheduledExportService.initialize();
    await advance(2 * MINUTE);

    expect(browser.savedFiles()).toHaveLength(1);
  });

  test('the old repeating alarms are replaced', async () => {
    browser.storage = {
      scheduled_export_config: { enabled: true, frequency: 'daily', time: '02:00', retention: 5, lastRun: local(2026, 0, 7, 2) }
    };
    browser.alarms.set('scheduled_backup', { name: 'scheduled_backup', scheduledTime: local(2026, 0, 9), periodInMinutes: 1440 });
    browser.alarms.set('scheduled_backup_cleanup', { name: 'scheduled_backup_cleanup', scheduledTime: local(2026, 0, 9), periodInMinutes: 1440 });

    await ScheduledExportService.initialize();

    expect([...browser.alarms.values()]).toEqual([{ name: 'scheduled_backup', scheduledTime: local(2026, 0, 8, 2) }]);
  });
});

describe('failed backups', () => {
  test('are retried every hour, shown in the settings, and never recorded', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'weekly', time: '02:00' });
    browser.downloadError = 'FILE_NO_SPACE';
    await advance(local(2026, 0, 14, 4, 30) - Date.now());

    expect(backupTimes).toEqual([2, 3, 4].map(hour => local(2026, 0, 14, hour)));
    expect(history()).toEqual([]);
    expect(config().lastError).toBe('FILE_NO_SPACE');

    browser.downloadError = null;
    await advance(HOUR);

    expect(history()).toHaveLength(1);
    expect(config().lastError).toBeNull();
    expect(nextAlarm()).toBe(local(2026, 0, 21, 2));
  });

  test('do not push good backups out', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'daily', time: '02:00', retention: 5 });
    await advance(5 * DAY);
    browser.downloadError = 'FILE_ACCESS_DENIED';

    await advance(DAY);

    expect(browser.savedFiles()).toHaveLength(5);
    expect(history()).toHaveLength(5);
  });

  test('include a state that could not be loaded', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'daily', time: '02:00' });
    const alarm = { name: 'scheduled_backup', scheduledTime: nextAlarm() };
    jest.setSystemTime(alarm.scheduledTime);

    await ScheduledExportService.handleAlarm(alarm, async () => { throw new Error('storage unavailable'); });

    expect(browser.savedFiles()).toEqual([]);
    expect(nextAlarm()).toBe(Date.now() + HOUR);
  });

  test('are reported by a manual backup', async () => {
    browser.downloadError = 'FILE_NO_SPACE';

    expect(await ScheduledExportService.triggerManualBackup(context)).toEqual({ success: false, error: 'FILE_NO_SPACE' });
    expect(history()).toEqual([]);
  });
});

describe('backup files', () => {
  test('contain the session and the extension data', async () => {
    const { tabIds } = browser.openWindow(urls('b', 2));
    await SnoozeService.snoozeTabs([tabIds[0]], Date.now() + DAY);

    const result = await ScheduledExportService.triggerManualBackup(context);

    expect(result).toMatchObject({ success: true, tabCount: 4, windowCount: 2, automatic: false });
    const [{ session, extensionData }] = browser.savedFiles();
    expect(session.tabs.map(tab => tab.url)).toEqual([...urls('a', 3), 'https://b.test/2']);
    expect(extensionData.rules[0].name).toBe('Rule');
    expect(extensionData.snoozedTabs[0].url).toBe('https://b.test/1');
    expect(extensionData.statistics).toEqual({ tabsClosed: 7 });
  });

  test('beyond the retention limit are deleted, oldest first', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'daily', time: '02:00', retention: 3 });

    await advance(6 * DAY);

    expect(browser.savedFiles()).toHaveLength(3);
    expect(history().map(backup => backup.timestamp)).toEqual([11, 12, 13].map(day => local(2026, 0, day, 2)));
  });

  test('a manual backup leaves the schedule alone', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'weekly', time: '02:00' });
    const due = nextAlarm();

    await ScheduledExportService.triggerManualBackup(context);

    expect(nextAlarm()).toBe(due);
    expect(config().nextRun).toBe(due);
  });
});

describe('changing settings while a backup runs', () => {
  async function runWhile(change) {
    await ScheduledExportService.enableScheduledExports({ frequency: 'daily', time: '02:00' });
    const alarm = { name: 'scheduled_backup', scheduledTime: nextAlarm() };
    jest.setSystemTime(alarm.scheduledTime);
    browser.alarms.clear();
    await ScheduledExportService.handleAlarm(alarm, async () => { await change(); return context(); });
  }

  test('disabling stays disabled', async () => {
    await runWhile(() => ScheduledExportService.disableScheduledExports());

    expect(config()).toMatchObject({ enabled: false, nextRun: null });
    expect(browser.alarms.size).toBe(0);
    expect(history()).toHaveLength(1);
  });

  test('a new time is kept', async () => {
    await runWhile(() => ScheduledExportService.enableScheduledExports({ frequency: 'daily', time: '05:00' }));

    expect(config().time).toBe('05:00');
    expect(nextAlarm()).toBe(local(2026, 0, 8, 5));
  });
});

// Chrome counts downloads from 1 again once its list has been cleared and it was restarted
describe('files that are not ours', () => {
  test('survive when Chrome gives them the number of an old backup', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'daily', time: '02:00', retention: 3 });
    await advance(3 * DAY);
    browser.clearDownloadList();
    ['my-thesis.pdf', 'taxes.pdf', 'photo.jpg'].forEach(browser.downloadFile);

    await advance(4 * DAY);

    expect(browser.filesOnDisk()).toEqual(expect.arrayContaining(['my-thesis.pdf', 'taxes.pdf', 'photo.jpg']));
    expect(history()).toHaveLength(3);
  });

  test('a new backup survives when it gets the number of an old one', async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'daily', time: '02:00', retention: 3 });
    await advance(3 * DAY);
    const old = browser.filesOnDisk();
    browser.clearDownloadList();

    await advance(DAY);
    expect(history().map(backup => backup.downloadId)).toEqual([2, 3, 1]);
    await advance(3 * DAY);

    // Chrome cannot delete files that are not in its list any more
    expect(browser.filesOnDisk().filter(name => !old.includes(name))).toHaveLength(3);
    expect(history().map(backup => backup.downloadId)).toEqual([2, 3, 4]);
  });

  test('are not mistaken for a backup in the list', async () => {
    const { downloadId } = await ScheduledExportService.triggerManualBackup(context);
    const [backup] = history();
    expect(await ScheduledExportService.validateBackup(backup)).toMatchObject({ exists: true, inHistory: true });

    browser.clearDownloadList();
    browser.downloadFile('my-thesis.pdf');

    expect(await ScheduledExportService.validateBackup(backup)).toEqual({ exists: false, inHistory: false });
    await ScheduledExportService.deleteBackup(downloadId, true);
    expect(browser.filesOnDisk()).toContain('my-thesis.pdf');
    expect(history()).toEqual([]);
  });

  test('a backup of an earlier version is still deleted, also if Chrome added a number to its name', async () => {
    await ScheduledExportService.triggerManualBackup(context);
    await ScheduledExportService.triggerManualBackup(context); // In the same second
    const [first, second] = browser.filesOnDisk();
    expect(second).toBe(first.replace('.json', ' (1).json'));
    browser.storage = {
      ...browser.storage,
      backup_history: history().map(backup => ({ ...backup, filename: first })) // Did not know about the number
    };

    await ScheduledExportService.enableScheduledExports({ frequency: 'daily', time: '02:00', retention: 1 });
    await advance(DAY);

    expect(browser.filesOnDisk()).toHaveLength(1);
    expect(browser.filesOnDisk()).not.toContain(first);
    expect(browser.filesOnDisk()).not.toContain(second);
  });
});

describe('while Chrome asks where to save each file', () => {
  beforeEach(async () => {
    await ScheduledExportService.enableScheduledExports({ frequency: 'daily', time: '02:00', retention: 3 });
    await advance(3 * DAY);
    browser.askWhereToSave();
  });

  test('a backup that nobody saves does not count, and no other is deleted for it', async () => {
    const before = browser.filesOnDisk();

    await advance(3 * DAY);

    expect(browser.filesOnDisk()).toEqual(before);
    expect(history()).toHaveLength(3);
    expect(config().lastRun).toBe(local(2026, 0, 10, 2));
    expect(backupTimes).toHaveLength(4); // One dialog, not one every hour
    expect((await ScheduledExportService.getScheduledExportConfig()).pendingBackup).toBeTruthy();
  });

  test('it counts as soon as the user has saved it, also after the worker has stopped', async () => {
    await advance(DAY);
    jest.setSystemTime(local(2026, 0, 11, 9));
    await startWorker();
    browser.answerSaveDialog();
    await settle();

    expect(browser.savedFiles()).toHaveLength(3);
    expect(history().map(backup => backup.timestamp)).toEqual([9, 10, 11].map(day => local(2026, 0, day, 2)));
    expect(config()).toMatchObject({ pendingBackup: null, lastError: null, nextRun: local(2026, 0, 12, 2) });
    expect(nextAlarm()).toBe(local(2026, 0, 12, 2));
  });

  test('under a name of the user it is known and cleaned up like the others', async () => {
    await advance(DAY);
    browser.answerSaveDialog({ name: 'sunday.json' });
    await settle();
    expect(history().at(-1).filename).toBe('sunday.json');

    for (const name of ['monday.json', 'tuesday.json', 'wednesday.json']) {
      await advance(DAY);
      browser.answerSaveDialog({ name });
      await settle();
    }

    expect(browser.filesOnDisk()).toEqual(['monday.json', 'tuesday.json', 'wednesday.json']);
  });

  test('saved over the same file every time, that file stays', async () => {
    for (let day = 0; day < 5; day++) {
      await advance(DAY);
      browser.answerSaveDialog({ name: 'tabs.json' });
      await settle();
    }

    expect(browser.filesOnDisk()).toEqual(['tabs.json']);
    expect(history()).toHaveLength(3);
  });

  test('cancelling is a failed backup and is tried again an hour later', async () => {
    await advance(DAY);
    const cancelled = Date.now();
    browser.answerSaveDialog({ cancel: true });
    await settle();

    expect(config()).toMatchObject({ pendingBackup: null, lastError: 'USER_CANCELED' });
    expect(nextAlarm()).toBe(cancelled + HOUR);
    expect(browser.filesOnDisk()).toHaveLength(3);
  });

  test('a dialog that was open when Chrome was closed is asked again', async () => {
    await advance(DAY);
    browser.removeListeners(); // Chrome closes and cancels the download
    browser.answerSaveDialog({ cancel: true });

    await startWorker();
    await ScheduledExportService.initialize();
    expect(config()).toMatchObject({ pendingBackup: null, lastError: 'USER_CANCELED' });
    await advance(HOUR);

    expect(backupTimes).toHaveLength(5);
  });

  test('a manual backup says that it waits, and does not open a second dialog', async () => {
    expect(await ScheduledExportService.triggerManualBackup(context)).toMatchObject({ success: false, waiting: true });
    expect(await ScheduledExportService.triggerManualBackup(context)).toMatchObject({ success: false, waiting: true });
    expect(backupTimes).toHaveLength(4);

    browser.answerSaveDialog({ cancel: true });
    await settle();

    expect(config()).toMatchObject({ pendingBackup: null, lastError: null }); // The user knows
    expect(nextAlarm()).toBe(local(2026, 0, 11, 2));
  });

  test('other downloads of the user change nothing', async () => {
    await advance(DAY);
    const { pendingBackup } = config();

    browser.downloadFile('my-thesis.pdf');
    await settle();

    expect(config().pendingBackup).toEqual(pendingBackup);
    expect(history()).toHaveLength(3);
  });

  test('a file of the user with the number of the waiting backup is not taken for it', async () => {
    await advance(DAY);
    const waiting = config().pendingBackup;
    browser.removeListeners(); // Chrome closes, and the list is cleared
    browser.clearDownloadList();
    for (let id = 1; id <= waiting.downloadId; id++) browser.downloadFile(`file-${id}.pdf`);

    await startWorker();
    await ScheduledExportService.initialize();

    expect(config().pendingBackup).toBeNull();
    expect(history()).toHaveLength(3);
    expect(nextAlarm()).toBe(Date.now() + HOUR);
  });

  test('switching backups off stops the checks and still records what the user saves', async () => {
    await advance(DAY);
    await ScheduledExportService.disableScheduledExports();
    await ScheduledExportService.handleAlarm({ name: 'scheduled_backup', scheduledTime: Date.now() }, context);
    expect(browser.alarms.size).toBe(0);

    browser.answerSaveDialog();
    await settle();

    expect(config()).toMatchObject({ enabled: false, nextRun: null, pendingBackup: null });
    expect(history().at(-1).timestamp).toBe(local(2026, 0, 11, 2));
    expect(browser.alarms.size).toBe(0);
  });
});

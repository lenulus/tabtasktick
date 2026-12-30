/**
 * Snoozing must never lose a tab or open it twice. These tests run SnoozeService and
 * WindowService together against a stateful fake browser and assert on what is open and what
 * is still snoozed.
 */

import { jest } from '@jest/globals';
import { createFakeBrowser, urls } from './utils/fake-browser.js';

const HOUR = 60 * 60 * 1000;
const originalChrome = global.chrome;

let browser;
let SnoozeService;
let WindowService;

/** Loads the services as a fresh service worker would: no state in memory, storage intact. */
async function startWorker() {
  jest.resetModules();
  SnoozeService = await import('../services/execution/SnoozeService.js');
  WindowService = await import('../services/execution/WindowService.js');
}

const snoozedUrls = () => (browser.storage.snoozedTabs || []).map(tab => tab.url);
const alarm = (name = 'snooze_next_wake') => ({ name, scheduledTime: Date.now() });
const advance = ms => jest.setSystemTime(Date.now() + ms);

beforeEach(async () => {
  jest.useFakeTimers({ now: new Date('2026-01-05T09:00:00Z'), doNotFake: ['setTimeout', 'nextTick', 'queueMicrotask'] });
  ['log', 'warn', 'error'].forEach(level => jest.spyOn(console, level).mockImplementation(() => {}));
  browser = createFakeBrowser();
  global.chrome = browser.chrome;
  await startWorker();
});

afterEach(() => {
  global.chrome = originalChrome;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('snoozing tabs', () => {
  test('stores the tabs, then closes them', async () => {
    const { tabIds } = browser.openWindow(urls('a', 3));

    await SnoozeService.snoozeTabs(tabIds.slice(0, 2), Date.now() + HOUR);

    expect(browser.allUrls()).toEqual(['https://a.test/3']);
    expect(snoozedUrls()).toEqual(['https://a.test/1', 'https://a.test/2']);
  });

  test('leaves the tabs open when they cannot be saved', async () => {
    const { tabIds } = browser.openWindow(urls('a', 2));
    browser.chrome.storage.local.set = async () => { throw new Error('QUOTA_BYTES quota exceeded'); };

    await expect(SnoozeService.snoozeTabs(tabIds, Date.now() + HOUR)).rejects.toThrow('quota');

    expect(browser.allUrls()).toEqual(urls('a', 2));
    expect(await SnoozeService.getSnoozedTabs()).toEqual([]);
  });

  test('snoozes the remaining tabs when one is already closed', async () => {
    const { tabIds } = browser.openWindow(urls('a', 2));

    await SnoozeService.snoozeTabs([9999, tabIds[0]], Date.now() + HOUR);

    expect(snoozedUrls()).toEqual(['https://a.test/1']);
    expect(browser.allUrls()).toEqual(['https://a.test/2']);
  });

  describe('tabs that could not come back', () => {
    const file = 'file:///home/me/notes.html';

    test('local files stay open, unless the user allows access to them', async () => {
      const { id: windowId, tabIds } = browser.openWindow([file, ...urls('a', 2)]);

      const first = await SnoozeService.snoozeTabs(tabIds.slice(0, 2), Date.now() + HOUR);
      expect(first).toMatchObject({ snoozed: [{ url: 'https://a.test/1' }], leftOpen: [{ tabId: tabIds[0], reason: 'localFile' }] });
      expect(browser.allUrls()).toEqual([file, 'https://a.test/2']);

      browser.canOpenFiles = true;
      expect((await SnoozeService.snoozeTabs([tabIds[0]], Date.now() + HOUR)).leftOpen).toEqual([]);
      advance(HOUR);
      await SnoozeService.handleAlarm(alarm());
      expect(browser.view().find(win => win.id === windowId).urls).toContain(file);
      expect(snoozedUrls()).toEqual([]);
    });

    test('private tabs stay open, and nothing about them is stored', async () => {
      const { id: windowId, tabIds } = browser.openWindow(['https://secret.test/1', 'https://secret.test/2']);
      for (const id of tabIds) await browser.chrome.tabs.update(id, { incognito: true });

      expect(await SnoozeService.snoozeTabs([tabIds[0]], Date.now() + HOUR))
        .toEqual({ snoozed: [], leftOpen: [{ tabId: tabIds[0], reason: 'private' }] });
      expect(await WindowService.snoozeWindow(windowId, HOUR)).toMatchObject({ tabCount: 0, leftOpen: [{}, {}] });

      expect(browser.allUrls()).toHaveLength(2);
      expect(JSON.stringify(browser.storage)).not.toContain('secret');
      expect(browser.storage.windowMetadata ?? {}).toEqual({});
    });

    test('the rest of a window is snoozed', async () => {
      const { id: windowId } = browser.openWindow([file, ...urls('a', 2)]);

      expect(await WindowService.snoozeWindow(windowId, HOUR)).toMatchObject({ tabCount: 2, leftOpen: [{ reason: 'localFile' }] });

      expect(browser.allUrls()).toEqual([file]);
    });
  });

  test('a tab comes back to the window it was in, also if a rule snoozed it', async () => {
    const first = browser.openWindow(urls('a', 2));
    browser.openWindow(urls('b', 1), { focused: true });

    await SnoozeService.snoozeTabs([first.tabIds[0]], Date.now() + HOUR, 'rule: Later');
    advance(HOUR);
    await SnoozeService.handleAlarm(alarm());

    expect(browser.view().find(win => win.id === first.id).urls.sort()).toEqual(urls('a', 2));
  });

  test('keeps every tab when snoozes overlap on a cold worker', async () => {
    const { tabIds } = browser.openWindow(urls('a', 5));

    await Promise.all(tabIds.map(id => SnoozeService.snoozeTabs([id], Date.now() + HOUR)));

    expect(snoozedUrls().sort()).toEqual(urls('a', 5));
  });
});

describe('waking tabs', () => {
  async function snooze(options = {}, count = 1) {
    browser.openWindow(['https://home.test/'], { focused: true });
    const source = browser.openWindow(urls('a', count));
    await SnoozeService.snoozeTabs(source.tabIds, Date.now() + HOUR, { sourceWindowId: source.id, ...options });
    return (await SnoozeService.getSnoozedTabs()).map(tab => tab.id);
  }

  test('keeps a tab snoozed when it cannot be opened', async () => {
    const ids = await snooze({}, 2);
    browser.unopenableUrls.add('https://a.test/1');

    const { newTabIds, failed } = await SnoozeService.wakeTabs(ids);

    expect(newTabIds).toHaveLength(1);
    expect(failed).toEqual([{ id: ids[0], url: 'https://a.test/1', error: 'Cannot open https://a.test/1' }]);
    expect(snoozedUrls()).toEqual(['https://a.test/1']);
  });

  test('retries a failed tab on the periodic check, not in a loop', async () => {
    await snooze();
    browser.unopenableUrls.add('https://a.test/1');
    advance(HOUR);
    await SnoozeService.handleAlarm(alarm());

    expect(snoozedUrls()).toEqual(['https://a.test/1']);
    expect(browser.alarms.has('snooze_next_wake')).toBe(false);
    expect(browser.alarms.has('snooze_periodic_check')).toBe(true);

    browser.unopenableUrls.clear();
    await SnoozeService.handleAlarm(alarm('snooze_periodic_check'));

    expect(browser.allUrls()).toEqual(['https://home.test/', 'https://a.test/1']);
    expect(snoozedUrls()).toEqual([]);
  });

  test('opens a new window when Chrome has none', async () => {
    await snooze({}, 3);
    browser.closeAllWindows();
    advance(HOUR);

    await SnoozeService.handleAlarm(alarm());

    expect(browser.view().map(win => win.urls)).toEqual([urls('a', 3)]);
    expect(snoozedUrls()).toEqual([]);
  });

  test('keeps a tab that is snoozed while others are waking', async () => {
    const ids = await snooze({}, 3);
    const other = browser.openWindow(['https://late.test/', 'https://stays.test/']);

    await Promise.all([
      SnoozeService.wakeTabs(ids),
      SnoozeService.snoozeTabs([other.tabIds[0]], Date.now() + HOUR)
    ]);

    expect(snoozedUrls()).toEqual(['https://late.test/']);
  });

  test('opens a tab once when two triggers wake it together', async () => {
    const ids = await snooze();

    await Promise.all([SnoozeService.wakeTabs(ids), SnoozeService.wakeTabs(ids)]);

    expect(browser.allUrls().filter(url => url === 'https://a.test/1')).toHaveLength(1);
  });

  test('restoration mode "new" opens one new window for tabs woken together', async () => {
    await snooze({ restorationMode: 'new' }, 3);
    advance(HOUR);

    await SnoozeService.handleAlarm(alarm());

    expect(browser.view().map(win => win.urls)).toEqual([['https://home.test/'], urls('a', 3)]);
  });

  test('restoration mode "original" returns to the source window', async () => {
    browser.openWindow(['https://home.test/'], { focused: true });
    const source = browser.openWindow(urls('a', 2));
    await SnoozeService.snoozeTabs([source.tabIds[0]], Date.now() + HOUR, { sourceWindowId: source.id });
    advance(HOUR);

    await SnoozeService.handleAlarm(alarm());

    expect(browser.view().find(win => win.id === source.id).urls.sort()).toEqual(urls('a', 2));
  });
});

describe('alarms', () => {
  test('are recreated when the worker starts after Chrome cleared them', async () => {
    const { tabIds } = browser.openWindow(urls('a', 1));
    const wakeAt = Date.now() + HOUR;
    await SnoozeService.snoozeTabs(tabIds, wakeAt);
    browser.alarms.clear(); // What an extension update does

    await startWorker();
    await SnoozeService.initialize();

    expect(browser.alarms.get('snooze_next_wake').scheduledTime).toBe(wakeAt);
    expect(browser.alarms.has('snooze_periodic_check')).toBe(true);
  });

  test('follow the earliest snooze', async () => {
    const { tabIds } = browser.openWindow(urls('a', 2));
    const now = Date.now();
    await SnoozeService.snoozeTabs([tabIds[0]], now + 3 * HOUR);
    await SnoozeService.snoozeTabs([tabIds[1]], now + HOUR);
    expect(browser.alarms.get('snooze_next_wake').scheduledTime).toBe(now + HOUR);

    advance(HOUR);
    await SnoozeService.handleAlarm(alarm());
    expect(browser.alarms.get('snooze_next_wake').scheduledTime).toBe(now + 3 * HOUR);
  });

  test('do not push back a periodic check that is already scheduled', async () => {
    const { tabIds } = browser.openWindow(urls('a', 1));
    await SnoozeService.snoozeTabs(tabIds, Date.now() + HOUR);
    const { scheduledTime } = browser.alarms.get('snooze_periodic_check');

    advance(4 * 60 * 1000);
    await startWorker();
    await SnoozeService.initialize();

    expect(browser.alarms.get('snooze_periodic_check').scheduledTime).toBe(scheduledTime);
  });

  test('are removed when nothing is snoozed', async () => {
    const { tabIds } = browser.openWindow(urls('a', 1));
    const { snoozed: [entry] } = await SnoozeService.snoozeTabs(tabIds, Date.now() + HOUR);

    await SnoozeService.deleteSnoozedTab(entry.id);

    expect(browser.alarms.size).toBe(0);
  });
});

describe('rescheduling', () => {
  test('works on a worker that has not loaded the list yet', async () => {
    const { tabIds } = browser.openWindow(urls('a', 1));
    const { snoozed: [entry] } = await SnoozeService.snoozeTabs(tabIds, Date.now() + HOUR);
    const newTime = Date.now() + 5 * HOUR;

    await startWorker();
    await SnoozeService.rescheduleSnoozedTab(entry.id, newTime);

    expect(browser.storage.snoozedTabs[0].snoozeUntil).toBe(newTime);
    expect(browser.alarms.get('snooze_next_wake').scheduledTime).toBe(newTime);
  });

  test('rejects an unknown tab or an invalid time', async () => {
    await expect(SnoozeService.rescheduleSnoozedTab('nope', Date.now())).rejects.toThrow('not found');
    await expect(SnoozeService.rescheduleSnoozedTab('nope', undefined)).rejects.toThrow('wake-up time');
  });
});

describe('snoozed windows', () => {
  const group = { title: 'Research', color: 'red' };

  async function snoozeWindow(count = 6, options = {}) {
    browser.openWindow(['https://home.test/'], { focused: true });
    const win = browser.openWindow(urls('a', count), options);
    return WindowService.snoozeWindow(win.id, HOUR);
  }
  const restored = () => browser.view().filter(win => win.urls.some(url => url.startsWith('https://a.test')));

  test('wake on their own as one window, once, with their group', async () => {
    await snoozeWindow(6, { group, grouped: 3 });
    expect(browser.allUrls()).toEqual(['https://home.test/']);
    await startWorker();
    advance(HOUR);

    // The alarm and the periodic check can arrive together
    await Promise.all([
      SnoozeService.handleAlarm(alarm()),
      SnoozeService.handleAlarm(alarm('snooze_periodic_check'))
    ]);
    await SnoozeService.handleAlarm(alarm('snooze_periodic_check'));

    expect(restored()).toEqual([
      expect.objectContaining({ urls: urls('a', 6), groups: [{ ...group, size: 3 }] })
    ]);
    expect(snoozedUrls()).toEqual([]);
    expect(browser.storage.windowMetadata).toEqual({});
  });

  test.each(['minimized', 'maximized', 'fullscreen', 'normal'])('restore every tab of a %s window', async (state) => {
    const { snoozeId } = await snoozeWindow(3, { state });

    const result = await WindowService.restoreWindow(snoozeId);

    expect(result).toMatchObject({ success: true, tabCount: 3, failed: [] });
    expect(restored()).toEqual([
      expect.objectContaining({ urls: urls('a', 3), state: state === 'minimized' ? 'normal' : state })
    ]);
    expect(snoozedUrls()).toEqual([]);
  });

  test('keep the tabs that could not be opened', async () => {
    const { snoozeId } = await snoozeWindow(3);
    browser.unopenableUrls.add('https://a.test/2');

    const result = await WindowService.restoreWindow(snoozeId);

    expect(result).toMatchObject({ success: false, tabCount: 2 });
    expect(result.failed.map(tab => tab.url)).toEqual(['https://a.test/2']);
    expect(snoozedUrls()).toEqual(['https://a.test/2']);
  });

  test('stay snoozed when the window cannot be created', async () => {
    const { snoozeId } = await snoozeWindow(3);
    browser.chrome.windows.create = async () => { throw new Error('Browser is shutting down'); };

    await expect(WindowService.restoreWindow(snoozeId)).rejects.toThrow('shutting down');

    expect(snoozedUrls()).toEqual(urls('a', 3));
    expect(Object.keys(browser.storage.windowMetadata)).toEqual([snoozeId]);
  });

  test('restore browser pages such as chrome://extensions', async () => {
    browser.openWindow(['https://home.test/'], { focused: true });
    const win = browser.openWindow(['chrome://extensions/', 'https://a.test/1']);
    const { snoozeId } = await WindowService.snoozeWindow(win.id, HOUR);

    await WindowService.restoreWindow(snoozeId);

    expect(restored()[0].urls).toEqual(['chrome://extensions/', 'https://a.test/1']);
  });

  test('do not close a tab opened while snoozing', async () => {
    browser.openWindow(['https://home.test/'], { focused: true });
    const win = browser.openWindow(urls('a', 2));
    const { remove } = browser.chrome.tabs;
    browser.chrome.tabs.remove = async (ids) => {
      await browser.chrome.tabs.create({ windowId: win.id, url: 'https://new.test/' });
      return remove(ids);
    };

    await WindowService.snoozeWindow(win.id, HOUR);

    expect(browser.allUrls()).toEqual(['https://home.test/', 'https://new.test/']);
    expect(snoozedUrls()).toEqual(urls('a', 2));
  });

  test('are deleted with their metadata', async () => {
    const { snoozeId } = await snoozeWindow(3);

    expect(await WindowService.deleteSnoozedWindow(snoozeId)).toBe(3);

    expect(snoozedUrls()).toEqual([]);
    expect(browser.storage.windowMetadata).toEqual({});
  });

  test('cleanup leaves metadata alone while its window is being snoozed', async () => {
    browser.openWindow(['https://home.test/'], { focused: true });
    const win = browser.openWindow(urls('a', 2), { state: 'maximized' });

    const [{ snoozeId }] = await Promise.all([
      WindowService.snoozeWindow(win.id, HOUR),
      ...Array.from({ length: 5 }, () => WindowService.cleanupOrphanedWindowMetadata())
    ]);

    expect(browser.storage.windowMetadata[snoozeId].state).toBe('maximized');
  });

  test('wake all restores windows as windows and tabs as tabs', async () => {
    await snoozeWindow(3);
    const extra = browser.openWindow(['https://b.test/1', 'https://b.test/2']);
    await SnoozeService.snoozeTabs([extra.tabIds[0]], Date.now() + HOUR, { sourceWindowId: extra.id });

    const result = await SnoozeService.wakeAllSnoozed();

    expect(result).toEqual({ windows: 1, tabs: 4, failed: [] });
    expect(restored()[0].urls).toEqual(urls('a', 3));
    expect(browser.view().find(win => win.id === extra.id).urls.sort()).toEqual(urls('b', 2));
  });
});

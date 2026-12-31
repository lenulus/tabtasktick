/**
 * Pages that are left over from meetings: which ones are recognized, and when the rule template closes them.
 */

import { getMeetingPage } from '../services/utils/meetingPages.js';
import { getRuleTemplates } from '../services/utils/ruleTemplates.js';
import { selectTabsMatchingRule } from '../services/selection/selectTabs.js';
import { createFakeBrowser } from './utils/fake-browser.js';

const TEAMS_CALL = '/l/meetup-join/19%3ameeting_abc%40thread.v2/0';

test.each([
  ['app', 'https://us02web.zoom.us/j/123456789?pwd=abc#success'],
  ['app', 'https://zoom.us/s/123456789?status=success#success'],
  ['app', 'https://us06web.zoom.us/postattendee?mn=abc'],
  ['app', `https://teams.microsoft.com/dl/launcher/launcher.html?url=%2F_%23${encodeURIComponent(TEAMS_CALL)}&type=meetup-join&deeplinkId=1`],
  ['app', 'https://teams.live.com/dl/launcher/launcher.html?type=meet&url=%2F_%23%2Fmeet%2F123'],
  ['browser', 'https://meet.google.com/abc-defg-hij'],
  ['browser', 'https://meet.google.com/abc-defg-hij?authuser=1'],
  ['browser', 'https://app.zoom.us/wc/123456789/join?fromPWA=1'],
  ['browser', 'https://us02web.zoom.us/wc/join/123456789'],
  ['browser', 'https://teams.microsoft.com/light-meetings/launch?agent=web'],
  ['browser', 'https://teams.microsoft.com/v2/?meetingjoin=true#/meet/123']
])('%s: %s', (kind, url) => expect(getMeetingPage(url)).toBe(kind));

test.each([
  'https://meet.google.com/', 'https://meet.google.com/landing', 'https://meet.google.com/new',
  'https://us02web.zoom.us/j/123456789?pwd=abc', // It still asks whether to open the app
  'https://zoom.us/meeting/schedule', 'https://app.zoom.us/wc/home', 'https://notzoom.us/j/1#success', 'https://example.com/zoom.us/j/1#success',
  'https://teams.microsoft.com/v2/', // All of Teams, with chats and files
  'https://teams.microsoft.com/dl/launcher/launcher.html?url=%2F_%23%2Fl%2Fchat%2F0&type=chat',
  'https://calendar.google.com/event?text=https://meet.google.com/abc-defg-hij', '', undefined
])('no meeting page: %s', url => expect(getMeetingPage(url)).toBeNull());

describe('the template "Close leftover meeting pages"', () => {
  const MINUTE = 60 * 1000;
  const rule = getRuleTemplates().find(({ id }) => id === 'close_meetings');

  /** Whether the rule matches a page that is unused and silent for so many minutes */
  async function matches(url, { unused, silent, ...tab }) {
    globalThis.chrome = createFakeBrowser().chrome;
    const now = Date.now();
    const page = {
      id: 1, windowId: 1, index: 0, url, title: 'x', status: 'complete', active: false, pinned: false, audible: false, groupId: -1,
      createdAt: now - 600 * MINUTE, lastAccessed: now - unused * MINUTE, leftAt: now - unused * MINUTE, quietSince: now - silent * MINUTE, ...tab
    };
    return (await selectTabsMatchingRule(rule, [page], [])).length === 1;
  }

  const APP = 'https://us02web.zoom.us/j/123456789#success';
  const CALL = 'https://meet.google.com/abc-defg-hij';

  test('a page that has opened the app is closed after 10 minutes', async () => {
    expect(await matches(APP, { unused: 11, silent: 11 })).toBe(true);
    expect(await matches(APP, { unused: 9, silent: 9 })).toBe(false);
  });

  test('a call in the browser stays until its tab was silent and unused for 2 hours', async () => {
    expect(await matches(CALL, { unused: 121, silent: 121 })).toBe(true);
    expect(await matches(CALL, { unused: 121, silent: 119 })).toBe(false); // The user works in other tabs during the call
    expect(await matches(CALL, { unused: 119, silent: 300 })).toBe(false);
    expect(await matches(CALL, { unused: 300, silent: 300, audible: true })).toBe(false);
    expect(await matches(CALL, { unused: 300, silent: 300, active: true })).toBe(false);
  });

  test('a call stays if it is not known since when the tab is silent', async () => {
    expect(await matches(CALL, { unused: 300, silent: 0, quietSince: undefined })).toBe(false);
  });
});

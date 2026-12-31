/**
 * @file meetingPages - Pages of Google Meet, Zoom and Microsoft Teams that are left over from meetings
 *
 * @module services/utils/meetingPages
 *
 * @architecture
 * - Layer: Utility (pure functions)
 * - Dependencies: None
 * - Used By: ruleConditions (subject `meeting`), healthReport
 */

/**
 * What each kind of page looks like. A page that is in neither list is no meeting page: when in doubt,
 * it stays open.
 *
 * `app`: it has opened the app of the service, or says that the meeting is over. Nobody needs it any more.
 * `browser`: the page of a call. Its address is the same before, during and after the call.
 */
const MEETING_PAGES = {
  app: [
    // Zoom adds #success once it has opened its app
    /^https:\/\/([\w-]+\.)*zoom(gov)?\.(us|com)\/[jsw]\/[^#]*#success$/,
    /^https:\/\/([\w-]+\.)*zoom(gov)?\.(us|com)\/postattendee\b/,
    // The same page opens chats and files as well: its type says what it is for
    /^https:\/\/teams\.(microsoft\.com|live\.com|cloud\.microsoft)\/dl\/launcher\/launcher\.html\?(.*&)?type=meet/
  ],
  browser: [
    /^https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}\b/,
    /^https:\/\/([\w-]+\.)*zoom(gov)?\.(us|com)\/wc\/(join\/)?\d+/,
    /^https:\/\/teams\.(microsoft\.com|live\.com|cloud\.microsoft)\/light-meetings\/launch\b/,
    /^https:\/\/teams\.(microsoft\.com|live\.com|cloud\.microsoft)\/(v2|_)\/?\?(.*&)?meetingjoin=true/
  ]
};

/**
 * Says whether a page belongs to a meeting.
 *
 * Chrome does not tell extensions whether a call is going on. For a page of the kind `browser`, look
 * at how long the tab has been silent and unused (`last_sound` and `last_access` in rules).
 *
 * @param {string} url
 * @returns {'app'|'browser'|null} `app` if the page has only opened the app of the service, `browser`
 *   if the call takes place in it, or null if it is no meeting page
 *
 * @example
 * getMeetingPage('https://us02web.zoom.us/j/123456789?pwd=abc#success'); // → 'app'
 * getMeetingPage('https://meet.google.com/abc-defg-hij'); // → 'browser'
 * getMeetingPage('https://meet.google.com/'); // → null
 */
export function getMeetingPage(url) {
  return Object.keys(MEETING_PAGES).find(kind => MEETING_PAGES[kind].some(pattern => pattern.test(url))) ?? null;
}

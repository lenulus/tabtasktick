/** "Top Domains" on the overview and in the popup lists websites, not Chrome's or our own pages. */

import { getTabStatistics } from '../services/selection/selectTabs.js';
import { createFakeBrowser } from './utils/fake-browser.js';

test('only websites are counted', async () => {
  const browser = createFakeBrowser();
  globalThis.chrome = browser.chrome;
  browser.openWindow([
    'chrome-extension://jomjmhhkpbeiamnhemijhcmggcaimlcc/dashboard/dashboard.html',
    'chrome-extension://jomjmhhkpbeiamnhemijhcmggcaimlcc/options/options.html',
    'chrome://newtab/', 'about:blank', 'file:///home/me/notes.txt', 'data:text/html,x',
    'https://www.docs.test/a', 'https://docs.test/b', 'https://news.test/'
  ]);
  const { topDomains, totalTabs } = await getTabStatistics();
  expect(topDomains).toEqual([{ domain: 'docs.test', count: 2 }, { domain: 'news.test', count: 1 }]);
  expect(totalTabs).toBe(9);
});

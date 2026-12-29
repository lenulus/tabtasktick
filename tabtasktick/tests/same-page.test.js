/**
 * Which addresses count as the same page. Closing a page that is not a copy is worse than leaving
 * a copy open, so everything counts that is not known to be unimportant.
 */

import { areDuplicates } from '../services/selection/selectTabs.js';

const LONG = 'x'.repeat(120);

test.each([
  ['posts of a forum', 'https://news.ycombinator.com/item?id=1', 'https://news.ycombinator.com/item?id=2'],
  ['searches on Bing', 'https://www.bing.com/search?q=cats', 'https://www.bing.com/search?q=dogs'],
  ['searches on DuckDuckGo', 'https://duckduckgo.com/?q=cats', 'https://duckduckgo.com/?q=dogs'],
  ['searches on google.de', 'https://www.google.de/search?q=cats', 'https://www.google.de/search?q=dogs'],
  ['pages of a Google search', 'https://www.google.com/search?q=cats', 'https://www.google.com/search?q=cats&start=10'],
  ['image searches on Google', 'https://www.google.com/search?udm=26&vsrid=a&q=', 'https://www.google.com/search?udm=26&vsrid=b&q='],
  ['searches in a company on LinkedIn', 'https://www.linkedin.com/company/a/people/?keywords=b', 'https://www.linkedin.com/company/a/people/?keywords=c'],
  ['Google Play apps', 'https://play.google.com/store/apps/details?id=a', 'https://play.google.com/store/apps/details?id=b'],
  ['messages in Gmail', 'https://mail.google.com/mail/u/0/#inbox/a', 'https://mail.google.com/mail/u/0/#inbox/b'],
  ['folders in Gmail', 'https://mail.google.com/mail/u/0/#inbox', 'https://mail.google.com/mail/u/0/#sent'],
  ['chats in Telegram', 'https://web.telegram.org/k/#@ann', 'https://web.telegram.org/k/#@bob'],
  ['tabs of a Google document', 'https://docs.google.com/document/d/1/edit?tab=t.0', 'https://docs.google.com/document/d/1/edit?tab=t.1'],
  ['pages of a list', 'https://shop.test/list?page=1', 'https://shop.test/list?page=2'],
  ['pages of GitHub issues', 'https://github.com/a/b/issues?page=1', 'https://github.com/a/b/issues?page=2'],
  ['searches on YouTube', 'https://www.youtube.com/results?search_query=a', 'https://www.youtube.com/results?search_query=b'],
  ['videos on Facebook', 'https://www.facebook.com/watch/?v=1', 'https://www.facebook.com/watch/?v=2'],
  ['pages of a web app', 'https://app.test/#/orders/1', 'https://app.test/#/orders/2'],
  ['pages of an older web app', 'https://app.test/#!orders', 'https://app.test/#!settings'],
  ['settings after the #', 'https://app.test/#id=1', 'https://app.test/#id=2'],
  ['work stored after the #', `https://draw.test/#pako:${LONG}a`, `https://draw.test/#pako:${LONG}b`],
  ['tabs that another extension has put to sleep', 'chrome-extension://abc/suspended.html#uri=https://a.test', 'chrome-extension://abc/suspended.html#uri=https://b.test'],
  ['sites with a similar name', 'https://notyoutube.com/watch?v=1&x=1', 'https://notyoutube.com/watch?v=1&x=2'],
  ['extras that are not known', 'https://blog.test/post', 'https://blog.test/post?ref=home'],
  ['upper and lower case', 'https://a.test/Page', 'https://a.test/page']
])('different: %s', (_, first, second) => {
  expect(areDuplicates(first, second)).toBe(false);
});

test.each([
  ['a link from a newsletter', 'https://blog.test/post', 'https://blog.test/post?utm_source=mail&mc_cid=1'],
  ['a link from an ad', 'https://shop.test/?id=1', 'https://shop.test/?gclid=2&id=1&fbclid=3'],
  ['another section', 'https://blog.test/post#intro', 'https://blog.test/post#end'],
  ['highlighted text', 'https://blog.test/post', `https://blog.test/post#:~:text=a/b=${LONG}`],
  ['another order', 'https://a.test/?a=1&b=2', 'https://a.test/?b=2&a=1'],
  ['a slash at the end', 'https://a.test/page', 'https://a.test/page/'],
  ['a default port', 'https://a.test/page', 'https://A.test:443/page'],
  ['a page of a PDF', 'https://a.test/doc.pdf', 'https://a.test/doc.pdf#page=2'],
  ['a shared video', 'https://www.youtube.com/watch?v=a', 'https://www.youtube.com/watch?v=a&feature=share&si=1'],
  ['a repeated search', 'https://www.google.com/search?q=cats&sca_esv=1', 'https://www.google.com/search?q=cats&sca_esv=2#ip=1'],
  ['a shared document', 'https://docs.google.com/document/d/1/edit', 'https://docs.google.com/document/d/1/edit?usp=sharing#heading=h.1'],
  ['a post', 'https://x.com/a/status/1', 'https://x.com/a/status/1?s=20&t=abc'],
  ['a profile', 'https://www.linkedin.com/in/a/', 'https://www.linkedin.com/in/a?trk=people'],
  ['a product', 'https://www.amazon.de/Lamp/dp/B000000001', 'https://www.amazon.de/Lamp/dp/B000000001?th=1&psc=1'],
  ['an issue on GitHub', 'https://github.com/a/b/issues/1', 'https://github.com/a/b/issues/1?ref=mail#issuecomment-2']
])('the same: %s', (_, first, second) => {
  expect(areDuplicates(first, second)).toBe(true);
});

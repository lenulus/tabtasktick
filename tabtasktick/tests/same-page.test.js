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
  ['upper and lower case', 'https://a.test/Page', 'https://a.test/page'],

  // The same letters in the encoding of the website instead of UTF-8
  ['Russian searches (windows-1251)', 'https://a.test/search?text=%EA%EE%F8%EA%E0', 'https://a.test/search?text=%F1%EE%E1%E0%EA'],
  ['Japanese searches (Shift JIS)', 'https://a.test/search?q=%93%8C%8B%9E', 'https://a.test/search?q=%95%9F%89%AA'],
  ['Japanese searches (EUC-JP)', 'https://a.test/search?q=%C5%EC%B5%FE', 'https://a.test/search?q=%C2%E7%BA%E5'],
  ['Chinese searches (GBK)', 'https://a.test/s?wd=%B9%E3%D6%DD', 'https://a.test/s?wd=%C9%EE%DB%DA'],
  ['German searches (Latin 1)', 'https://a.test/?q=B%E4r', 'https://a.test/?q=B%F6r'],
  ['values without a name', 'https://a.test/?=1', 'https://a.test/?=2'],
  ['parameter names in such an encoding', 'https://a.test/?%EA=1', 'https://a.test/?%F1=1'],

  ['shops of two sellers on Amazon', 'https://www.amazon.com/s?me=A1SELLER&marketplaceID=X', 'https://www.amazon.com/s?me=A2SELLER&marketplaceID=X'],
  ['searches in a shop and on all of Amazon', 'https://www.amazon.de/s?k=lamp&me=A1SELLER', 'https://www.amazon.de/s?k=lamp'],
  ['a product from two sellers', 'https://www.amazon.com/dp/B000?smid=A1', 'https://www.amazon.com/dp/B000?smid=A2'],

  ['advanced searches for exact words', 'https://www.google.com/search?as_q=&as_epq=red+cat', 'https://www.google.com/search?as_q=&as_epq=blue+dog'],
  ['a search on one website and everywhere', 'https://www.google.com/search?q=cat&as_sitesearch=a.test', 'https://www.google.com/search?q=cat'],
  ['a search in one language and in all', 'https://www.google.com/search?q=cat&lr=lang_de', 'https://www.google.com/search?q=cat'],
  ['a search with the results that were left out', 'https://www.google.com/search?q=cat&filter=0', 'https://www.google.com/search?q=cat'],
  ['job offers', 'https://www.google.com/search?q=jobs&udm=8&htidocid=one', 'https://www.google.com/search?q=jobs&udm=8&htidocid=two'],
  ['pictures of a search', 'https://www.google.com/search?q=cat&udm=2#imgrc=one', 'https://www.google.com/search?q=cat&udm=2#imgrc=two'],

  ['sheets of a spreadsheet', 'https://docs.google.com/spreadsheets/d/abc/edit#gid=1', 'https://docs.google.com/spreadsheets/d/abc/edit#gid=2'],
  ['searches in Google Docs', 'https://docs.google.com/document/u/0/?q=letter', 'https://docs.google.com/document/u/0/?q=invoice'],
  ['data of a spreadsheet', 'https://docs.google.com/spreadsheets/d/abc/gviz/tq?tq=select+A', 'https://docs.google.com/spreadsheets/d/abc/gviz/tq?tq=select+B'],

  ['comments on a video', 'https://www.youtube.com/watch?v=abc&lc=one', 'https://www.youtube.com/watch?v=abc&lc=two'],
  ['comments on Facebook', 'https://www.facebook.com/permalink.php?story_fbid=1&id=2&comment_id=3', 'https://www.facebook.com/permalink.php?story_fbid=1&id=2&comment_id=4'],
  ['comments on LinkedIn', 'https://www.linkedin.com/feed/update/urn:li:activity:1?commentUrn=one', 'https://www.linkedin.com/feed/update/urn:li:activity:1?commentUrn=two'],
  ['pictures of an Instagram post', 'https://www.instagram.com/p/abc/?img_index=1', 'https://www.instagram.com/p/abc/?img_index=2'],
  ['issues next to a GitHub issue', 'https://github.com/a/b/issues/1?issue=a%7Cb%7C2', 'https://github.com/a/b/issues/1?issue=a%7Cb%7C3'],
  ['places in a podcast', 'https://open.spotify.com/episode/abc?t=1000', 'https://open.spotify.com/episode/abc?t=2000']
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
  ['an issue on GitHub', 'https://github.com/a/b/issues/1', 'https://github.com/a/b/issues/1?ref=mail#issuecomment-2'],
  ['spaces written in two ways', 'https://a.test/?q=red+cat', 'https://a.test/?q=red%20cat'],
  ['letters written in two ways', 'https://a.test/?q=%7Ecat&r=%c3%a4', 'https://a.test/?r=%C3%A4&q=~cat'],
  ['an older encoding in small and capital letters', 'https://a.test/?q=%ea%ee', 'https://a.test/?q=%EA%EE'],
  ['tracking next to an older encoding', 'https://a.test/?q=%EA%EE&utm_source=mail', 'https://a.test/?q=%EA%EE'],
  ['a percent sign', 'https://a.test/?q=100%', 'https://a.test/?q=100%25'],
  ['a search from the address bar and from Google', 'https://www.google.com/search?q=cat&oq=ca&gs_lcrp=x&sourceid=chrome&ie=UTF-8', 'https://www.google.com/search?q=cat&sca_esv=1&source=hp&ei=y&iflsig=z&ved=0&uact=5&sclient=gws-wiz'],
  ['a search on Amazon', 'https://www.amazon.com/s?k=lamp&crid=1&sprefix=lamp%2Caps%2C150&ref=nb_sb_noss_1', 'https://www.amazon.com/s?k=lamp&qid=17&ds=v1&xpid=abc&ref=sr_pg_1'],
  ['a product on Amazon', 'https://www.amazon.com/dp/B000?th=1&psc=1&pd_rd_w=x', 'https://www.amazon.com/dp/B000'],
  ['a photo on Facebook', 'https://www.facebook.com/photo/?fbid=1&set=a.2&type=3&__cft__[0]=x&__tn__=y', 'https://www.facebook.com/photo/?fbid=1&set=a.2'],
  ['headings of a document', 'https://docs.google.com/document/d/abc/edit?usp=sharing#heading=h.one', 'https://docs.google.com/document/d/abc/edit#heading=h.two'],
  ['slides of a presentation', 'https://docs.google.com/presentation/d/abc/edit?slide=id.p1#slide=id.p1', 'https://docs.google.com/presentation/d/abc/edit#slide=id.p2'],
  ['a video from a link', 'https://www.youtube.com/watch?v=abc&si=x&pp=y&ab_channel=Z', 'https://www.youtube.com/watch?v=abc']
])('the same: %s', (_, first, second) => {
  expect(areDuplicates(first, second)).toBe(true);
});

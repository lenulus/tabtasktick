/**
 * The tabs that are open in the store pictures, and local stand-ins for their websites.
 *
 * Nothing is loaded from the internet: every page is answered here, with its title and an icon that
 * shows the first letter of the website. So the pictures look the same each time, and hold no logos.
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import https from 'https';
import os from 'os';
import path from 'path';

const H = 60 * 60 * 1000;
const D = 24 * H;

/** Window, address, title and time without use. Titles are in English: these are pages of websites */
const PAGES = [
  [0, 'https://mail.google.com/mail/u/0/', 'Inbox (4)', 0],
  [0, 'https://calendar.google.com/calendar/u/0/r/week', 'Calendar - Week', 1 * H],
  [0, 'https://github.com/acme/app/pulls', 'Pull requests · acme/app', 1 * H],
  [0, 'https://github.com/acme/app/pull/482', 'Pricing page redesign by sam · Pull Request #482', 2 * H],
  [0, 'https://github.com/acme/app/issues', 'Issues · acme/app', 3 * H],
  [0, 'https://docs.google.com/document/d/launch-plan/edit', 'Launch plan', 2 * H],
  [0, 'https://docs.google.com/spreadsheets/d/budget/edit', 'Budget', 26 * H],
  [0, 'https://docs.google.com/document/d/press/edit', 'Press release, draft 2', 2 * D],
  [0, 'https://app.slack.com/client/T01/C02', 'launch (Channel) - Acme', 0.5 * H],
  [0, 'https://us02web.zoom.us/j/83945612345#success', 'Launch Meeting - Zoom', 3 * H],
  [0, 'https://us02web.zoom.us/j/81122334455#success', 'Launch Meeting - Zoom', 27 * H],
  [0, 'https://us02web.zoom.us/j/86677889900#success', 'Launch Meeting - Zoom', 2 * D],
  [0, 'https://stackoverflow.com/questions/1/debounce', 'How do I debounce a function? - Stack Overflow', 3 * D],
  [0, 'https://developer.mozilla.org/en-US/docs/Web/CSS/color-scheme', 'color-scheme - CSS | MDN', 3 * D],
  [1, 'https://chatgpt.com/c/lisbon', 'Trip to Lisbon', 9 * D],
  [1, 'https://chatgpt.com/c/regex', 'Regex for dates', 12 * D],
  [1, 'https://claude.ai/chat/letter', 'Cover letter draft', 8 * D],
  [1, 'https://claude.ai/chat/names', 'Names for a newsletter', 11 * D],
  [1, 'https://gemini.google.com/app/dinner', 'Dinner ideas', 20 * D],
  [1, 'https://medium.com/@maria/build-times', 'How we cut our build time in half', 10 * D],
  [1, 'https://medium.com/@jonas/one-database', 'Moving to one database', 14 * D],
  [1, 'https://dev.to/lee/small-tools', 'Small tools I use every day', 9 * D],
  [1, 'https://gardening.substack.com/p/tomatoes', 'Tomatoes on a balcony', 15 * D],
  [1, 'https://www.amazon.com/dp/B01', 'Desk lamp', 4 * D],
  [1, 'https://www.amazon.com/dp/B02', 'Monitor arm', 4 * D],
  [1, 'https://www.amazon.com/dp/B03', 'Standing desk', 5 * D],
  [2, 'https://www.youtube.com/watch?v=bread', 'How to bake sourdough bread', 3 * D],
  [2, 'https://www.youtube.com/watch?v=bike', 'Fix a flat tire in five minutes', 6 * D],
  [2, 'https://en.wikipedia.org/wiki/Night_train', 'Night train - Wikipedia', 5 * D],
  [2, 'https://en.wikipedia.org/wiki/Lisbon', 'Lisbon - Wikipedia', 6 * D],
  [2, 'https://www.reddit.com/r/solotravel/comments/1', 'Three days in Lisbon? : r/solotravel', 6 * D],
  [2, 'https://news.ycombinator.com/item?id=1', 'Show HN: A clock', 7 * D]
];

/** Pages that are open more than once in their window */
const COPIES = [[0, 4], [2, 3], [3, 1], [5, 2], [23, 2], [28, 1]]; // Index in PAGES, number of copies

/** Pages that are open in another window as well */
const COPIES_ELSEWHERE = [[1, 1], [2, 1], [5, 2], [8, 2]]; // Index in PAGES, window

/** Fills the windows up: a pull request, a document and so on for each number */
const SERIES = [
  [0, n => `https://github.com/acme/app/issues/${300 + n}`, n => `Issue #${300 + n} · acme/app`, 2],
  [2, n => `https://stackoverflow.com/questions/${100 + n}/question`, n => `Question ${100 + n} - Stack Overflow`, 6],
  [1, n => `https://docs.google.com/document/d/notes-${n}/edit`, n => `Notes, week ${n}`, 5],
  [2, n => `https://en.wikipedia.org/wiki/Railway_station_${n}`, n => `Railway station ${n} - Wikipedia`, 8]
];

/**
 * @param {number} count - How many tabs there are in all windows together
 * @returns {{window: number, url: string, title: string, unusedFor: number}[]}
 */
export function getDemoTabs(count) {
  const pages = PAGES.map(([window, url, title, unusedFor]) => ({ window, url, title, unusedFor }));
  const tabs = [...pages, ...COPIES.flatMap(([index, copies]) => (
    Array.from({ length: copies }, (_, n) => ({ ...pages[index], unusedFor: pages[index].unusedFor + (n + 1) * H }))
  )), ...COPIES_ELSEWHERE.map(([index, window]) => ({ ...pages[index], window }))];
  for (let n = 1; tabs.length < count; n++) {
    const [window, getUrl, getTitle, days] = SERIES[n % SERIES.length];
    tabs.push({ window, url: getUrl(n), title: getTitle(n), unusedFor: days * D + n * H });
  }
  return tabs.slice(0, count);
}

const COLORS = ['#c2410c', '#b45309', '#15803d', '#0f766e', '#1d4ed8', '#6d28d9', '#a21caf', '#be123c', '#475569'];

/** A square with the first letter of the website */
function getIcon(host) {
  const name = host.split('.').at(-2) ?? host; // "zoom" of us02web.zoom.us
  const color = COLORS[[...host].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % COLORS.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${color}"/>`
    + `<text x="16" y="23" font-family="Arial, sans-serif" font-size="20" font-weight="700" text-anchor="middle" fill="#fff">${name[0].toUpperCase()}</text></svg>`;
}

/**
 * Starts a web server that answers for all websites. Playwright could answer as well, but Chrome loads
 * the pages of new tabs before Playwright knows about them.
 *
 * @param {{url: string, title: string}[]} tabs
 * @returns {Promise<{args: string[], stop: function(): void}>} `args` are for starting Chrome. With
 *   them, every address leads to this server
 */
export async function serveWebsites(tabs) {
  const withoutHash = url => url.replace(/#.*/, '');
  const titles = new Map(tabs.map(({ url, title }) => [withoutHash(url), title]));

  const server = https.createServer(createCertificate(), ({ url, headers: { host } }, response) => {
    const website = host.replace(/:\d+$/, '');
    if (url === '/favicon.svg') {
      response.setHeader('content-type', 'image/svg+xml');
      response.end(getIcon(website));
      return;
    }
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end(`<title>${titles.get(`https://${website}${url}`) ?? website}</title><link rel="icon" href="/favicon.svg">`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  return {
    args: [
      `--host-resolver-rules=MAP * 127.0.0.1:${server.address().port}`,
      '--no-proxy-server',
      '--ignore-certificate-errors'
    ],
    stop() {
      server.closeAllConnections();
      server.close();
    }
  };
}

/** Only for this run. Chrome is told not to check it */
function createCertificate() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ttt-cert-'));
  const [keyFile, certFile] = ['key.pem', 'cert.pem'].map(name => path.join(folder, name));
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-keyout', keyFile, '-out', certFile
    ], { stdio: 'ignore' });
    return { key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) };
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

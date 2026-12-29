import { escapeHtml, safeColor } from '../services/utils/html.js';
import { getFaviconUrl } from '../services/utils/favicon.js';

describe('escapeHtml', () => {
  /** What a browser makes of the text, once inside an element and once inside an attribute */
  function show(text) {
    const div = document.createElement('div');
    div.innerHTML = `<p title="${escapeHtml(text)}" data-x='${escapeHtml(text)}'>${escapeHtml(text)}</p>`;
    const p = div.firstChild;
    return { elements: div.querySelectorAll('*').length, attributes: p.attributes.length, title: p.title, x: p.dataset.x, text: p.textContent };
  }

  test.each([
    '<img src=x onerror=alert(1)>',
    '"><b>bold</b>',
    '\' data-more="1',
    'Q&A &amp; "tips" for <beginners>'
  ])('shows %s as it is', text => {
    expect(show(text)).toEqual({ elements: 1, attributes: 2, title: text, x: text, text });
  });

  test('shows nothing for a missing value, and numbers as they are', () => {
    expect(['', null, undefined, 0, false].map(escapeHtml)).toEqual(['', '', '', '0', 'false']);
  });
});

describe('safeColor', () => {
  test.each(['#fff', '#667eea', '#667eea80', 'blue', 'rgb(1, 2, 3)', 'hsl(120, 70%, 50%)', 'rgba(1 2 3 / 50%)'])('keeps %s', color => {
    expect(safeColor(color, 'grey')).toBe(color);
  });

  test.each([
    'red; background: url(https://tracker.example/)',
    'url(https://tracker.example/)',
    '"><b>',
    'var(--x)',
    '',
    null,
    undefined,
    7
  ])('replaces %s', color => {
    expect(safeColor(color, 'grey')).toBe('grey');
  });
});

describe('getFaviconUrl', () => {
  const originalGetURL = chrome.runtime.getURL;
  beforeEach(() => { chrome.runtime.getURL = path => `chrome-extension://id${path}`; });
  afterEach(() => { chrome.runtime.getURL = originalGetURL; });

  test('asks Chrome and never a website', () => {
    const url = new URL(getFaviconUrl('https://intranet.example/a?b=1&c=2#d'));

    expect(url.protocol).toBe('chrome-extension:');
    expect(url.pathname).toBe('/_favicon/');
    expect(url.searchParams.get('pageUrl')).toBe('https://intranet.example/a?b=1&c=2#d');
  });

  test('also returns an icon for a page without an address', () => {
    expect(new URL(getFaviconUrl(undefined)).searchParams.get('pageUrl')).toBe('about:blank');
  });
});

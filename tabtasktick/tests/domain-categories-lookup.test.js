/**
 * Which categories a website belongs to. Rules close tabs by category.
 */

import { CATEGORIZED_DOMAINS, getCategoriesForDomain } from '../lib/domain-categories.js';

test.each(['mail', 'meet', 'chat', 'calendar', 'drive', 'keep', 'docs', 'photos', 'accounts', 'myaccount', 'gemini', 'maps', 'colab.research'])(
  '%s.google.com does not count as a search engine', service => {
    expect(getCategoriesForDomain(`${service}.google.com`)).not.toContain('search');
  }
);

test('the mail of other search engines does not either', () => {
  for (const domain of ['mail.yahoo.com', 'mail.yandex.ru', 'mail.aol.com', 'mail.baidu.com']) {
    expect(getCategoriesForDomain(domain)).not.toContain('search');
  }
  expect(getCategoriesForDomain('mail.google.com')).toEqual(['communication', 'productivity']);
});

test('searching still counts as searching', () => {
  for (const domain of ['google.com', 'www.google.com', 'images.google.com', 'search.yahoo.com', 'bing.com', 'www.bing.com', 'duckduckgo.com']) {
    expect(getCategoriesForDomain(domain)[0]).toBe('search');
  }
});

test('other subdomains belong to the categories of their website', () => {
  expect(getCategoriesForDomain('gist.github.com')).toEqual(getCategoriesForDomain('github.com'));
  expect(getCategoriesForDomain('unknown.test')).toEqual([]);
});

test('no website is listed twice', () => {
  const domains = CATEGORIZED_DOMAINS.map(({ domain }) => domain);
  expect(domains.filter((domain, index) => domains.indexOf(domain) !== index)).toEqual([]);
});

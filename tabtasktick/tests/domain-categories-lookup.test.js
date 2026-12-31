/**
 * Which categories a website belongs to. Rules close tabs by category.
 */

import { CATEGORIZED_DOMAINS, DOMAIN_CATEGORIES, getCategoriesForDomain } from '../lib/domain-categories.js';
import { matchesConditions } from '../services/selection/ruleConditions.js';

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

test('every category of a website exists', () => {
  const categories = CATEGORIZED_DOMAINS.flatMap(({ categories, formerly }) => [...categories, ...formerly ? [formerly] : []]);
  expect(categories.filter(category => !DOMAIN_CATEGORIES[category])).toEqual([]);
});

describe('AI assistants', () => {
  /** What a rule with "Category in" or "Category not in" says about a website */
  const matches = (domain, operator, ...value) => {
    const [category, ...otherCategories] = getCategoriesForDomain(domain);
    const tab = { id: 1, url: `https://${domain}/`, domain, category, categories: [category, ...otherCategories] };
    return matchesConditions(tab, { all: [{ subject: 'category', operator, value }] }, { tabs: [tab], idx: {} });
  };

  test.each(['chatgpt.com', 'claude.ai', 'gemini.google.com', 'copilot.microsoft.com', 'www.perplexity.ai'])('%s is one', domain => {
    expect(matches(domain, 'in', 'ai')).toBe(true);
    expect(matches(domain, 'nin', 'ai')).toBe(false);
  });

  test.each(['chatgpt.com', 'gemini.google.com', 'notebooklm.google.com', 'copilot.microsoft.com'])(
    'rules for Productivity still mean %s, as before there was a category for AI', domain => {
      expect(matches(domain, 'in', 'productivity')).toBe(true);
      expect(matches(domain, 'nin', 'productivity')).toBe(false);
      expect(matches(domain, 'nin', 'productivity', 'news')).toBe(false);
    }
  );

  test('websites that had no category before do not get into rules for Productivity', () => {
    expect(matches('claude.ai', 'in', 'productivity')).toBe(false);
  });

  test('other websites of the same companies are none', () => {
    for (const domain of ['google.com', 'mail.google.com', 'docs.google.com', 'microsoft.com', 'mistral.ai']) {
      expect(getCategoriesForDomain(domain)).not.toContain('ai');
    }
  });
});

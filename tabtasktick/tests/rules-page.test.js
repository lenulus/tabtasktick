/**
 * The page with the rules: what each rule did this week, and the templates behind "Add Rule". It uses
 * the HTML of the dashboard. tests/e2e/rules-page.spec.js checks it in Chrome.
 *
 * @jest-environment jsdom
 */

import { readFileSync } from 'fs';
import { jest } from '@jest/globals';
import { loadRulesView as load, refreshRulesView } from '../dashboard/modules/views/rules.js';
import { getRuleTemplates } from '../services/utils/ruleTemplates.js';

const HTML = readFileSync(new URL('../dashboard/dashboard.html', import.meta.url), 'utf8');
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];

let rules, results, previews;

beforeEach(() => {
  document.body.innerHTML = new window.DOMParser().parseFromString(HTML, 'text/html').body.innerHTML;
  window.Element.prototype.scrollIntoView = jest.fn();
  rules = [];
  results = [];
  previews = getRuleTemplates().map(({ id, then }) => ({ id, action: then[0].type, tabs: 0 }));
  chrome.runtime.sendMessage = jest.fn(async ({ action, rule }) => {
    if (action === 'getRules') return clone(rules);
    if (action === 'getRuleResults') return results;
    if (action === 'getTemplatePreviews') return previews;
    if (action === 'getSettings') return { settings: {} };
    if (action === 'addRule') rules.push({ ...clone(rule), id: `r${rules.length}` });
    return { success: true };
  });
});

const clone = value => JSON.parse(JSON.stringify(value));
const settled = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
const loadRulesView = async () => {
  await load();
  await settled();
};
const click = async selector => {
  $(selector).click();
  await settled();
};
const texts = selector => $$(selector).map(element => element.textContent.trim());

test('each rule says what it did this week, or that it is off', async () => {
  const rule = { when: { all: [] }, then: [{ action: 'close' }], trigger: { type: 'manual' } };
  rules = [
    { ...rule, id: 'a', name: 'A', enabled: true }, { ...rule, id: 'b', name: 'B', enabled: true },
    { ...rule, id: 'c', name: 'C', enabled: false }, { ...rule, id: 'd', name: 'D', enabled: false }
  ];
  results = [
    { ruleId: 'a', name: 'A', counts: { close: 2, 'close-duplicates': 1 } },
    { ruleId: 'd', name: 'D', counts: { close: 1 } }
  ];
  await loadRulesView();
  expect(texts('.rule-week')).toEqual([
    'This week: closed 2 tabs, closed 1 duplicate', 'Nothing this week yet', 'Switched off', 'This week: closed 1 tab'
  ]);
});

test('every template has words for what it would do now', async () => {
  previews = previews.map(preview => ({ ...preview, tabs: 2 }));
  await loadRulesView();
  await click('#addRuleBtn');
  expect(texts('.rule-template-now')).toHaveLength(previews.length);
  texts('.rule-template-now').forEach(text => expect(text).toMatch(/^Would (close|group|snooze|suspend) 2 tabs now$/));

  previews = previews.map(preview => ({ ...preview, tabs: 0 }));
  await click('#addRuleBtn');
  await click('#addRuleBtn');
  expect(new Set(texts('.rule-template-now'))).toEqual(new Set(['Nothing to do now']));
});

test('a template is added switched off, stays in its place, and leads to its rule', async () => {
  await loadRulesView();
  expect($('#rulesEmptyState').style.display).not.toBe('none');
  await click('#createFirstRuleBtn');
  expect($('#rulesEmptyState').style.display).toBe('none');

  const row = '.rule-template[data-template-id="close_media"]';
  $(`${row} button`).focus();
  $(`${row} button`).click();
  await click(`${row} button`); // Double click
  expect(rules).toMatchObject([{ originalSampleId: 'close_media', enabled: false }]);
  expect($(`${row} .rule-template-added`).textContent).toBe('Added');
  expect(document.activeElement).toBe($(`${row} button`));

  await click(`${row} button`);
  expect(rules).toHaveLength(1);
  expect($('.rule-card').classList).toContain('shown');
  expect(document.activeElement).toBe($('.rule-card .rule-toggle'));

  // The next time it is no longer offered
  await click('#addRuleBtn');
  await click('#addRuleBtn');
  expect($(row)).toBe(null);
});

test('a template that could not be added can be added again', async () => {
  await loadRulesView();
  await click('#addRuleBtn');
  const { sendMessage } = chrome.runtime;
  chrome.runtime.sendMessage = async message => (message.action === 'addRule' ? { error: 'No storage' } : sendMessage(message));
  const button = '.rule-template[data-template-id="sample_1"] button';
  await click(button);
  expect(rules).toEqual([]);

  chrome.runtime.sendMessage = sendMessage;
  await click(button);
  expect(rules).toHaveLength(1);
});

test('the list of templates stays open while the dashboard refreshes itself, and is closed on the next visit', async () => {
  await loadRulesView();
  await click('#addRuleBtn');
  expect($('#addRuleBtn').getAttribute('aria-expanded')).toBe('true');
  await refreshRulesView();
  expect($('#addRulePanel').hidden).toBe(false);
  await loadRulesView();
  expect($('#addRulePanel').hidden).toBe(true);
  expect($('#addRuleBtn').textContent).toBe('Add Rule');
});

test('what a rule does is said in words, also for rules that were not written with the editor', async () => {
  const rule = { when: { all: [] }, trigger: { type: 'manual' }, enabled: true };
  rules = [
    [{ action: 'close-duplicates', keep: 'newest', scope: 'per-window' }], [{ action: 'close-duplicates', keep: 'mru' }],
    [{ action: 'group', by: 'domain' }], [{ action: 'group', name: 'Work' }]
  ].map((then, n) => ({ ...rule, id: `r${n}`, name: `R${n}`, then }));
  await loadRulesView();
  expect(texts('.rule-card .rule-action').map(text => text.replace(/^Then:\s*/, ''))).toEqual([
    'Close duplicates in each window separately (keep the newest)', 'Close duplicates (keep mru)', 'Group tabs by domain', 'Group tabs as “Work”'
  ]);
});

/**
 * A rule snoozes for as long as it says, whichever version of the editor saved it.
 */

import { runRules } from '../lib/engine.v2.services.js';
import { getSnoozeDuration } from '../lib/action-validator.js';
import * as SnoozeService from '../services/execution/SnoozeService.js';
import { createFakeBrowser } from './utils/fake-browser.js';

const HOUR = 60 * 60 * 1000;
let browser;

beforeEach(async () => {
  browser = createFakeBrowser();
  globalThis.chrome = browser.chrome;
});

async function snoozeWith(action) {
  browser.openWindow(['https://a.test/1', 'https://b.test/']);
  const rule = { id: 'r', name: 'R', enabled: true, when: { subject: 'url', operator: 'contains', value: 'a.test' }, then: [{ type: 'snooze', ...action }] };
  const start = Date.now();
  const results = await runRules([rule], { chrome });
  const entries = (await SnoozeService.getSnoozedTabs()).filter(tab => tab.createdAt >= start);
  return { results, hours: entries.map(tab => Math.round((tab.snoozeUntil - start) / HOUR)) };
}

test.each([
  ['the editor', { for: '3d' }, 72],
  ['older versions of the editor', { until: '3d' }, 72],
  ['an edited template: the last choice wins', { for: '24h', until: '2h' }, 2],
  ['no duration', {}, 1]
])('saved by %s', async (_, action, hours) => {
  expect((await snoozeWith(action)).hours).toEqual([hours]);
});

test('a tab is left alone if the duration cannot be read', async () => {
  const { results, hours } = await snoozeWith({ for: 'h' });
  expect(hours).toEqual([]);
  expect(results.rules[0].actions).toMatchObject([{ success: false, error: 'Invalid snooze duration: h' }]);
  expect(browser.view()[0].urls).toContain('https://a.test/1');
});

test('getSnoozeDuration defaults to one hour', () => {
  expect(getSnoozeDuration({ type: 'snooze' })).toBe('1h');
});

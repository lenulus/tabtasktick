/**
 * An update from version 1.4.16 or older: its rules are brought up to date once, before they run
 */

import { Buffer } from 'buffer';
import { test, expect } from './fixtures/extension.js';
import { send, openDashboard, startWebsite, stopWorker } from './fixtures/pages.js';
import { RULES_VERSION } from '../../lib/migrate-rules.js';

let website;

test.beforeAll(async () => { website = await startWebsite(); });
test.afterAll(() => website.stop());

const OLD_RULES = [
  {
    // Did nothing before. Would close every page now
    id: 'never-worked', name: 'Close all but Dev', enabled: true,
    when: { all: [{ subject: 'category', operator: 'nin', value: ['dev'] }] },
    then: [{ type: 'close' }], trigger: { type: 'repeat', repeat_every: '1h' }
  },
  {
    id: 'immediate', name: 'Close ungrouped', enabled: true,
    when: { none: [{ subject: 'group', operator: 'is', value: true }] },
    then: [{ type: 'close' }], trigger: { type: 'immediate' }
  },
  {
    id: 'worked', name: 'Pin docs', enabled: true,
    when: { all: [{ subject: 'url', operator: 'contains', value: '/docs' }] },
    then: [{ type: 'pin' }], trigger: { type: 'immediate' }
  },
  {
    // From a template, edited by the user
    id: 'template', name: 'My inactive tabs', enabled: true, originalSampleId: 'sample_6',
    when: { all: [{ subject: 'domain', operator: 'eq', value: 'x.com' }, { subject: 'age', operator: 'gt', value: '7d' }] },
    then: [{ type: 'close' }], trigger: { type: 'repeat', repeat_every: '1h' }
  }
];

const readRules = page => page.evaluate(() => chrome.storage.local.get(['rules', 'rulesVersion']));

/** Leaves the rules behind as an older version would, and starts the background again, as an update does */
async function updateFrom(page, rules) {
  await stopWorker(page, {
    // Right before: if it was asked for anything after this, it would update the rules itself, and be
    // stopped before it has told the user
    beforeStop: () => page.evaluate(async oldRules => {
      await chrome.storage.local.remove('rulesVersion');
      await chrome.storage.local.set({ rules: oldRules });
    }, rules)
  });
  await send(page, { action: 'getRules' });
}

test('rules that would act on more tabs are switched off, and the user is told', async ({ testPage }) => {
  await updateFrom(testPage, OLD_RULES);

  const { rules, rulesVersion } = await readRules(testPage);
  expect(rulesVersion).toBe(RULES_VERSION);
  expect(rules.map(({ id, enabled, switchedOffByUpdate }) => ({ id, enabled, switchedOffByUpdate }))).toEqual([
    { id: 'never-worked', enabled: false, switchedOffByUpdate: true },
    { id: 'immediate', enabled: false, switchedOffByUpdate: true },
    { id: 'worked', enabled: true },
    { id: 'template', enabled: true }
  ]);
  expect(rules[3].when.all[1]).toEqual({ subject: 'last_access', operator: 'gt', value: '7d' });
  await expect.poll(() => testPage.evaluate(async () => Object.keys(await chrome.notifications.getAll()))).toEqual(['rules-switched-off']);
  await expect.poll(() => testPage.evaluate(async () => (await chrome.alarms.getAll()).map(({ name }) => name).filter(name => name.startsWith('rule-'))))
    .toEqual(['rule-repeat:template']);

  // A page is opened: only the rule that worked before runs
  const tabId = await testPage.evaluate(async url => (await chrome.tabs.create({ url, active: false })).id, `${website.base}/docs`);
  await expect.poll(() => testPage.evaluate(async id => (await chrome.tabs.get(id)).pinned, tabId)).toBe(true);
  await testPage.evaluate(id => chrome.tabs.remove(id), tabId);
});

test('the dashboard explains it until the rule is switched on, also after further starts', async ({ testPage, context, extensionId }) => {
  const dashboard = await openDashboard(context, extensionId, 'rules');
  const card = name => dashboard.locator('.rule-card', { has: dashboard.locator('h3', { hasText: name }) });
  await expect(dashboard.locator('.rule-note')).toHaveCount(2);
  await expect(card('Close all but Dev').locator('.rule-note')).toContainText('older versions missed some of the tabs');
  await expect(card('Pin docs').locator('.rule-note')).toHaveCount(0);

  // The user switches one on. It works, and nothing switches it off again
  await send(testPage, { action: 'patchRules', updates: [{ id: 'immediate', enabled: true }] });
  await expect(dashboard.locator('.rule-note')).toHaveCount(1);
  await dashboard.close();
  await context.serviceWorkers()[0].evaluate(() => chrome.runtime.onInstalled.dispatch({ reason: 'update', previousVersion: '1.4.17' }));
  await testPage.waitForTimeout(500);

  const { rules } = await readRules(testPage);
  expect(rules.find(rule => rule.id === 'immediate')).toMatchObject({ enabled: true });
  expect(rules.find(rule => rule.id === 'immediate')).not.toHaveProperty('switchedOffByUpdate');
  await send(testPage, { action: 'updateRules', rules: [] });
});

test('a click on the notification opens the rules', async ({ context }) => {
  const opened = context.waitForEvent('page');
  await context.serviceWorkers()[0].evaluate(() => chrome.notifications.onClicked.dispatch('rules-switched-off'));
  const page = await opened;
  await expect(page.locator('#rules')).toBeVisible();
  await page.close();
});

test('rules of an old backup are treated the same way', async ({ testPage, context, extensionId }) => {
  const dashboard = await openDashboard(context, extensionId, 'export-import');
  const importBackup = async rulesVersion => {
    const backup = { format: 'TabMaster Export v2', session: { tabs: [], groups: [], windows: [] }, extensionData: { rules: OLD_RULES, ...rulesVersion } };
    await dashboard.setInputFiles('#importFile', { name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)) });
    await dashboard.click('#confirmImport');
  };
  const isOn = async () => (await readRules(testPage)).rules.map(rule => rule.enabled);

  await importBackup();
  await expect(dashboard.getByText('4 rules, 2 rules switched off for safety')).toBeVisible();
  expect(await isOn()).toEqual([false, false, true, true]);
  expect((await readRules(testPage)).rules[3].when.all[1].subject).toBe('last_access');
  await dashboard.click('.nav-item[data-view="rules"]');
  await expect(dashboard.locator('.rule-note')).toHaveCount(2);

  // A backup of this version is restored as it is
  await dashboard.click('.nav-item[data-view="export-import"]');
  await importBackup({ rulesVersion: RULES_VERSION });
  await expect.poll(isOn).toEqual([true, true, true, true]);
  expect((await readRules(testPage)).rules[3].when.all[1].subject).toBe('age');
  expect((await send(testPage, { action: 'exportData', options: { format: 'json' } })).extensionData.rulesVersion).toBe(RULES_VERSION);
  await dashboard.close();
});

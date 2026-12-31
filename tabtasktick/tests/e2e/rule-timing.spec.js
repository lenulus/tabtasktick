/**
 * Rules run when they are set to run, and not at other times. The schedules themselves are covered
 * in tests/scheduler.test.js; this checks them with real tabs, alarms and service worker restarts.
 */

import http from 'http';
import { test, expect } from './fixtures/extension.js';

let server;
let base;

test.beforeAll(async () => {
  server = http.createServer((request, response) => {
    response.setHeader('content-type', 'text/html');
    const script = request.url === '/asks' ? 'onbeforeunload = event => event.preventDefault()' : '';
    response.end(`<title>${request.url}</title><button>Click</button><script>${script}</script>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const send = (page, message) => page.evaluate(m => chrome.runtime.sendMessage(m), message);
const saveRules = (page, rules) => send(page, { action: 'updateRules', rules });
const readRules = page => page.evaluate(async () => (await chrome.storage.local.get('rules')).rules);
const readAlarm = (page, name) => page.evaluate(n => chrome.alarms.get(n), name);

/** Paths of the open test tabs, sorted */
const openPaths = page => page.evaluate(async prefix => {
  const tabs = await chrome.tabs.query({});
  return tabs.filter(tab => tab.url.startsWith(prefix)).map(tab => tab.url.slice(prefix.length)).sort();
}, base);

/** Opens a tab and waits until it has its address: before that, no rule and no test can find it */
const openTab = (page, path) => page.evaluate(async url => {
  const { id } = await chrome.tabs.create({ url, active: false });
  const isFound = async () => (await chrome.tabs.get(id)).url !== '';
  while (!await isFound().catch(() => true)) { // A rule may have closed it already
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}, base + path);

/** Stops the background service worker, as Chrome does when it is idle, and starts it again */
async function restartWorker(page) {
  await send(page, { action: 'getScheduledTriggers' });
  const session = await page.context().newCDPSession(page);
  await session.send('ServiceWorker.enable');
  await session.send('ServiceWorker.stopAllWorkers');
  await session.detach();
  await send(page, { action: 'getScheduledTriggers' });
}

const closeRule = (id, path, trigger, extra = {}) => ({
  id, name: id, enabled: true, trigger, then: [{ type: 'close' }],
  when: { all: [{ subject: 'url', operator: 'eq', value: base + path }] }, ...extra
});

test.describe('Rule timing', () => {
  test.afterEach(async ({ page, extensionId }) => {
    await page.goto(`chrome-extension://${extensionId}/options/options.html`);
    await saveRules(page, []);
    await page.evaluate(async prefix => {
      const tabs = await chrome.tabs.query({});
      await chrome.tabs.remove(tabs.filter(tab => tab.url.startsWith(prefix)).map(tab => tab.id));
    }, base);
  });

  test('saving, switching or deleting a rule does not run the repeat rules', async ({ testPage }) => {
    const daily = closeRule('daily', '/daily', { type: 'repeat', repeat_every: '1d' });
    const other = closeRule('other', '/other', { type: 'manual' });
    await openTab(testPage, '/daily');
    await saveRules(testPage, [daily, other]);
    await expect.poll(() => openPaths(testPage)).toEqual([]); // It runs when it is switched on

    await openTab(testPage, '/daily');
    await expect.poll(() => openPaths(testPage)).toEqual(['/daily']);
    const alarm = await readAlarm(testPage, 'rule-repeat:daily');
    await saveRules(testPage, [daily, { ...other, name: 'Renamed' }]);
    await send(testPage, { action: 'toggleRule', ruleId: 'other' });
    await send(testPage, { action: 'deleteRule', ruleId: 'other' });
    await restartWorker(testPage);
    await testPage.waitForTimeout(500);
    expect(await openPaths(testPage)).toEqual(['/daily']);
    expect(await readAlarm(testPage, 'rule-repeat:daily')).toEqual(alarm);

    await saveRules(testPage, []);
    expect(await readAlarm(testPage, 'rule-repeat:daily')).toBeUndefined();
  });

  test('a "once" rule runs once, then switches itself off', async ({ testPage }) => {
    const rule = closeRule('once', '/once', { type: 'once', once_at: new Date(Date.now() + 1500).toISOString() });
    await openTab(testPage, '/once');
    await saveRules(testPage, [rule]);
    await expect.poll(() => openPaths(testPage)).toEqual([]);
    await expect.poll(async () => (await readRules(testPage))[0].enabled).toBe(false);

    await openTab(testPage, '/once');
    await expect.poll(() => openPaths(testPage)).toEqual(['/once']);
    for (let i = 0; i < 3; i++) await restartWorker(testPage);
    await saveRules(testPage, [rule]); // A page with an older copy, in which it is still on
    await testPage.waitForTimeout(500);
    expect(await openPaths(testPage)).toEqual(['/once']);
    expect((await readRules(testPage))[0].enabled).toBe(false);
  });

  test('two rules against duplicates leave one copy', async ({ testPage }) => {
    const template = (id, keep, scope) => ({
      id, name: id, enabled: true, trigger: { type: 'immediate', debounce: true, debounceDuration: 0.3 },
      when: { all: [{ subject: 'duplicate', operator: 'is', value: true }] }, then: [{ type: 'close-duplicates', keep, scope }]
    });
    await saveRules(testPage, [template('oldest', 'oldest', 'global'), template('newest', 'newest', 'per-window')]);

    for (const path of ['/a', '/b', '/c']) {
      await openTab(testPage, path);
      await openTab(testPage, path);
      await testPage.waitForTimeout(1000);
      expect(await openPaths(testPage)).toContain(path);
    }
    expect(await openPaths(testPage)).toEqual(['/a', '/b', '/c']);
  });

  test('a rule waiting for an answer to "Leave site?" does not hold up the others for long', async ({ testPage, context }) => {
    const page = await context.newPage();
    const asked = page.waitForEvent('dialog');
    page.on('dialog', () => {}); // Not answered yet
    await page.goto(`${base}/asks`);
    await page.click('button');
    await openTab(testPage, '/next');
    await saveRules(testPage, [closeRule('asks', '/asks', { type: 'manual' }), closeRule('next', '/next', { type: 'manual' })]);

    testPage.evaluate(() => { chrome.runtime.sendMessage({ action: 'executeRule', ruleId: 'asks' }); });
    const dialog = await asked;
    await send(testPage, { action: 'executeRule', ruleId: 'next' });
    expect(await openPaths(testPage)).toEqual(['/asks']);

    await dialog.accept();
    await expect.poll(() => openPaths(testPage)).toEqual([]);
  });

  test('two rules about duplicates leave a copy, also if one of them waits for an answer to "Leave site?"', async ({ testPage, context }) => {
    test.setTimeout(40000); // The second rule waits 10 seconds for the first
    await openTab(testPage, '/asks');
    const page = await context.newPage();
    const asked = page.waitForEvent('dialog');
    page.on('dialog', () => {}); // Not answered yet
    await page.goto(`${base}/asks`);
    await page.click('button');
    const keep = strategy => closeRule(strategy, '/asks', { type: 'manual' }, { then: [{ type: 'close-duplicates', keep: strategy }] });
    await saveRules(testPage, [keep('oldest'), keep('newest')]);

    testPage.evaluate(() => { chrome.runtime.sendMessage({ action: 'executeRule', ruleId: 'oldest' }); });
    const dialog = await asked;
    expect(await send(testPage, { action: 'executeRule', ruleId: 'newest' })).toMatchObject({ success: true, actionCount: 0 });
    expect(await openPaths(testPage)).toEqual(['/asks', '/asks']);

    await dialog.accept();
    await expect.poll(() => openPaths(testPage)).toEqual(['/asks']);
  });

  test('test mode started by a sleeping worker gives all rules back, without running them', async ({ testPage }) => {
    const daily = closeRule('daily', '/daily', { type: 'repeat', repeat_every: '1d' });
    const isEnabled = async () => (await readRules(testPage))[0]?.enabled;
    await openTab(testPage, '/daily');
    await saveRules(testPage, [daily]);
    await expect.poll(() => openPaths(testPage)).toEqual([]); // It runs when it is switched on
    await openTab(testPage, '/daily');

    for (const testModeActive of [true, false]) {
      const session = await testPage.context().newCDPSession(testPage);
      await session.send('ServiceWorker.enable');
      await session.send('ServiceWorker.stopAllWorkers');
      await session.detach();
      await testPage.evaluate(active => chrome.storage.local.set({ testModeActive: active }), testModeActive);
      await expect.poll(isEnabled).toBe(!testModeActive);
    }
    await testPage.waitForTimeout(500);
    expect(await openPaths(testPage)).toEqual(['/daily']);
    expect(await readAlarm(testPage, 'rule-repeat:daily')).toBeTruthy();
  });

  test.describe('in the rule editor', () => {
    const open = async (page, extensionId) => {
      await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#rules`);
      await expect(page.locator('#addRuleBtn')).toBeVisible();
    };

    test('a snooze action snoozes for as long as it says', async ({ page, extensionId }) => {
      await open(page, extensionId);
      await page.click('#addRuleBtn');
      await page.click('#addCustomRuleBtn');
      await page.fill('#ruleName', 'Snooze it');
      await page.fill('.value-string', '/snooze');
      await page.click('#addActionBtn');
      await page.selectOption('#newActionType', 'snooze');
      await page.click('.add-action-confirm');
      await expect(page.locator('#newActionType')).toHaveCount(0);
      const number = page.locator('.action-param-snooze-value');
      await number.fill('3');
      await number.blur();
      await page.selectOption('.action-param-snooze-unit', 'd');
      await number.fill(''); // Not a number: goes back to the last one
      await number.blur();
      await expect(number).toHaveValue('3');
      await page.selectOption('#triggerType', 'manual');
      await page.click('#saveRuleBtn');
      await expect(page.locator('.rule-card')).toContainText('for 3d');

      await openTab(page, '/snooze');
      await expect.poll(() => openPaths(page)).toEqual(['/snooze']);
      const [rule] = await readRules(page);
      await send(page, { action: 'executeRule', ruleId: rule.id });
      const snoozed = await page.evaluate(async () => (await chrome.storage.local.get('snoozedTabs')).snoozedTabs);
      expect((snoozed.at(-1).snoozeUntil - Date.now()) / 86400000).toBeCloseTo(3, 1);
    });

    test('templates for inactive tabs leave the tab you are reading alone', async ({ page, extensionId }) => {
      await open(page, extensionId);
      await page.click('#addRuleBtn');
      for (const id of ['sample_4', 'sample_5', 'sample_6', 'sample_8']) {
        const template = page.locator(`.rule-template[data-template-id="${id}"]`);
        await template.locator('[data-action="add"]').click();
        await expect(template.locator('[data-action="show"]')).toBeVisible();
      }

      const rules = await readRules(page);
      expect(rules).toHaveLength(4);
      for (const { when } of rules) {
        expect(when.all).toContainEqual({ subject: 'last_access', operator: 'gt', value: expect.stringMatching(/^(30|60)m$/) });
        expect(when.all).toContainEqual({ subject: 'active', operator: 'is', value: false });
        expect(when.all.map(({ subject }) => subject)).not.toContain('age');
      }
    });

    test('the date is shown in local time and survives editing', async ({ page, extensionId }) => {
      const session = await page.context().newCDPSession(page);
      await session.send('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
      const once_at = '2099-07-01T16:30:00.000Z'; // 09:30 in Los Angeles
      await open(page, extensionId);
      await saveRules(page, [closeRule('later', '/later', { type: 'once', once_at })]);

      await page.click('.rule-card button[data-action="edit"]');
      await expect(page.locator('#onceAt')).toHaveValue('2099-07-01T09:30');
      await page.fill('#ruleName', 'Later');
      await page.click('#saveRuleBtn');
      await expect(page.locator('.rule-card')).toContainText('Later');
      expect((await readRules(page))[0].trigger.once_at).toBe(once_at);

      await page.click('.rule-card button[data-action="edit"]');
      await page.fill('#onceAt', '2099-07-02T10:00');
      await page.click('#saveRuleBtn');
      await expect.poll(async () => (await readAlarm(page, 'rule-once:later')).scheduledTime).toBe(Date.parse('2099-07-02T17:00:00Z'));
    });

    test('a "once" rule is shown as off after it has run, and says why it stays off', async ({ page, extensionId }) => {
      await open(page, extensionId);
      await saveRules(page, [closeRule('once', '/once', { type: 'once', once_at: new Date(Date.now() + 1500).toISOString() })]);
      const toggle = page.locator('.rule-card .rule-toggle');
      await expect(toggle).toBeChecked();
      await expect(toggle).not.toBeChecked();

      await toggle.evaluate(element => element.click());
      await expect(page.locator('.notification')).toContainText('a time that has passed');
      await expect(toggle).not.toBeChecked();
    });
  });
});

/**
 * "Protect pinned tabs" and "Protect tab groups": the settings are for the buttons and for new rules,
 * and each rule does what it says itself. The details are covered in tests/rule-protection.test.js.
 */

import { test, expect } from './fixtures/extension.js';
import { send, startWebsite, openDashboard, openExtensionPage, stopWorker } from './fixtures/pages.js';

let website;

test.beforeAll(async () => { website = await startWebsite(); });
test.afterAll(() => website.stop());

const isX = { all: [{ subject: 'url', operator: 'contains', value: '/x' }] };
const closing = { id: 'closing', name: 'Close x', enabled: false, when: isX, then: [{ type: 'close' }], trigger: { type: 'manual' } };
const grouping = { id: 'grouping', name: 'Group by domain', enabled: false, when: isX, then: [{ type: 'group', group_by: 'domain' }], trigger: { type: 'manual' } };
const byCondition = { ...closing, id: 'byCondition', name: 'Close pinned x', when: { all: [...isX.all, { subject: 'pinned', operator: 'is', value: true }] } };

const setSettings = (page, skipPinnedByDefault, keepGroupsByDefault) => (
  send(page, { action: 'updateSettings', settings: { skipPinnedByDefault, keepGroupsByDefault } })
);
const readFlags = async page => Object.fromEntries((await send(page, { action: 'getRules' })).map(({ id, flags }) => [id, flags]));

test.beforeEach(async ({ testPage }) => {
  await setSettings(testPage, true, true);
  await send(testPage, { action: 'updateRules', rules: [] });
});

/** Opens a window in which the first pages are in a group with this name */
async function openWindow(page, paths, title, grouped) {
  return page.evaluate(async ([url, name, count]) => {
    const window = await chrome.windows.create({ url, focused: false });
    const tabIds = window.tabs.slice(0, count).map(tab => tab.id);
    const groupId = await chrome.tabs.group({ tabIds, createProperties: { windowId: window.id } });
    await chrome.tabGroups.update(groupId, { title: name });
    return window.id;
  }, [paths.map(path => website.base + path), title, grouped]);
}

const readGroups = (page, windowId) => page.evaluate(async id => {
  const groups = await chrome.tabGroups.query({ windowId: id });
  const tabs = await chrome.tabs.query({ windowId: id });
  return Object.fromEntries(groups.map(({ id: groupId, title }) => [title, tabs.filter(tab => tab.groupId === groupId).length]));
}, windowId);

const waitUntilLoaded = (page, windowId) => expect.poll(() => page.evaluate(async id => (
  (await chrome.tabs.query({ windowId: id })).every(tab => tab.status === 'complete')
), windowId)).toBe(true);

test('changing a setting changes no rule, unless the user wants it to', async ({ context, extensionId, testPage }) => {
  for (const rule of [closing, grouping, byCondition]) await send(testPage, { action: 'addRule', rule });
  const all = { skipPinned: true, keepGroups: true };
  expect(await readFlags(testPage)).toEqual({ closing: all, grouping: all, byCondition: all });

  const options = await openExtensionPage(context, extensionId, 'options/options.html');
  const dialog = options.locator('#updateRulesDialog');
  const toggle = id => options.locator(`#${id}`).evaluate(element => element.click());

  // Only one of the rules acts on pinned tabs because of the setting
  await toggle('skipPinnedByDefault');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.dialog-question')).toHaveText('1 rule leaves pinned tabs alone. Should it act on them too from now on?');
  await expect(dialog.locator('li')).toHaveText(['Close x']);
  await dialog.getByText('Leave rules as they are').click();
  await expect(dialog).toBeHidden();
  expect((await send(testPage, { action: 'getSettings' })).settings.skipPinnedByDefault).toBe(false);
  expect(await readFlags(testPage)).toEqual({ closing: all, grouping: all, byCondition: all });

  // Back again: now nothing differs, so nothing is asked
  await toggle('skipPinnedByDefault');
  await expect.poll(async () => (await send(testPage, { action: 'getSettings' })).settings.skipPinnedByDefault).toBe(true);
  await expect(dialog).toBeHidden();

  await toggle('keepGroupsByDefault');
  await expect(dialog.locator('li')).toHaveText(['Group by domain']);
  await dialog.getByText('Update 1 rule').click();
  await expect(options.getByText('Rules updated')).toBeVisible();
  expect((await readFlags(testPage)).grouping).toEqual({ skipPinned: true, keepGroups: false });

  // Escape leaves them as they are as well, also after an answer
  await toggle('keepGroupsByDefault');
  await expect(dialog).toBeVisible();
  await options.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  expect((await readFlags(testPage)).grouping.keepGroups).toBe(false);

  // Resetting the settings asks as well if that changes one
  await toggle('skipPinnedByDefault');
  await dialog.getByText('Update 1 rule').click();
  await expect.poll(async () => (await readFlags(testPage)).closing.skipPinned).toBe(false);
  options.once('dialog', question => question.accept());
  await options.locator('#resetSettings').evaluate(element => element.click());
  await expect(dialog.locator('.dialog-question')).toHaveText('1 rule acts on pinned tabs. Should it leave them alone from now on?');
  await dialog.getByText('Update 1 rule').click();
  await expect.poll(async () => (await readFlags(testPage)).closing.skipPinned).toBe(true);
  await options.close();
});

test('a new rule starts with the settings, and keeps what was chosen', async ({ context, extensionId, testPage }) => {
  await setSettings(testPage, false, true);
  const dashboard = await openDashboard(context, extensionId, 'rules');
  const openEditor = async () => {
    await dashboard.click('#addRuleDropdown');
    await dashboard.click('#addCustomRuleBtn');
  };
  const pinned = dashboard.getByLabel('Protect pinned tabs');
  const groups = dashboard.getByLabel('Protect tab groups');

  await openEditor();
  await expect(pinned).not.toBeChecked();
  await expect(groups).toBeHidden();
  await dashboard.fill('#ruleName', 'New rule');
  await dashboard.fill('#conditionsContainer .value-input', 'x.test');
  await dashboard.click('#addActionBtn');
  await dashboard.selectOption('#newActionType', 'group');
  await dashboard.click('.add-action-confirm');
  await expect(pinned).toBeDisabled(); // Pinned tabs cannot be in a group
  await expect(groups).toBeChecked();
  await groups.uncheck();
  await dashboard.click('#saveRuleBtn');
  await expect(dashboard.locator('.rule-card')).toHaveCount(1);
  await expect(dashboard.locator('.rule-protection')).toHaveCount(0);
  expect(Object.values(await readFlags(testPage))).toEqual([{ skipPinned: false, keepGroups: false }]);

  // The settings are read again for every new rule, and never for one that exists
  await setSettings(testPage, true, true);
  await openEditor();
  await expect(pinned).toBeChecked();
  await dashboard.click('#cancelRuleBtn');
  await dashboard.click('.rule-card [data-action="edit"]');
  await expect(groups).not.toBeChecked();
  await groups.check();
  await dashboard.click('#saveRuleBtn');
  await expect(dashboard.locator('.rule-protection')).toHaveText('Protects: tab groups');

  // So do templates
  await dashboard.click('#addRuleDropdown');
  await dashboard.locator('.dropdown-item', { hasText: 'Close duplicate tabs' }).click();
  await expect(dashboard.locator('.rule-protection')).toHaveText(['Protects: tab groups', 'Protects: pinned tabs']);
  await dashboard.close();
});

for (const title of ['My project', 'github.com']) test(`"Group by Domain" leaves tabs in the group "${title}" while groups are protected`, async ({ testPage }) => {
  const windowId = await openWindow(testPage, ['/x1', '/x2', '/x3', '/x4'], title, 2);
  await waitUntilLoaded(testPage, windowId);
  expect((await send(testPage, { action: 'getQuickOrganizePreview' })).domainGroups).toBe(1);

  const { keptInGroups } = await send(testPage, { action: 'groupByDomain', windowId });
  expect(keptInGroups).toBe(2);
  expect(await readGroups(testPage, windowId)).toEqual({ [title]: 2, '127.0.0.1': 2 });

  await setSettings(testPage, true, false);
  expect((await send(testPage, { action: 'groupByDomain', windowId })).keptInGroups).toBe(0);
  expect(await readGroups(testPage, windowId)).toEqual({ '127.0.0.1': 4 });
  await testPage.evaluate(id => chrome.windows.remove(id), windowId);
});

test('the page says why nothing was grouped', async ({ context, extensionId, testPage }) => {
  const dashboard = await openDashboard(context, extensionId, 'groups');
  await dashboard.evaluate(async url => {
    const { id } = await chrome.windows.getCurrent();
    const tabs = await Promise.all([1, 2].map(n => chrome.tabs.create({ windowId: id, url: `${url}/x${n}`, active: false })));
    await chrome.tabGroups.update(await chrome.tabs.group({ tabIds: tabs.map(tab => tab.id) }), { title: 'My project' });
  }, website.base);
  await waitUntilLoaded(testPage, await dashboard.evaluate(async () => (await chrome.windows.getCurrent()).id));

  await dashboard.click('#groupByDomainBtn');
  await expect(dashboard.getByText('No tabs to group by domain. 2 tabs stay in their groups, because tab groups are protected in the settings.')).toBeVisible();
  await testPage.evaluate(async () => chrome.tabs.remove((await chrome.tabs.query({ url: 'http://127.0.0.1/*' })).map(tab => tab.id)));
  await dashboard.close();
});

test('rules of version 1.4.17 do the same as before, and then no longer depend on the settings', async ({ testPage }) => {
  for (const isProtected of [true, false]) {
    await stopWorker(testPage, {
      beforeStop: () => testPage.evaluate(([rules, skipPinnedByDefault]) => (
        chrome.storage.local.set({ rules, rulesVersion: 3, settings: { skipPinnedByDefault } })
      ), [[closing, grouping], isProtected])
    });
    const flags = { skipPinned: isProtected, keepGroups: true };
    expect(await readFlags(testPage)).toEqual({ closing: flags, grouping: flags });

    await setSettings(testPage, !isProtected, false);
    const windowId = await openWindow(testPage, ['/x1', '/x2', '/x3', '/other'], 'My project', 2);
    await waitUntilLoaded(testPage, windowId);
    await send(testPage, { action: 'executeRule', ruleId: 'grouping' });
    expect(await readGroups(testPage, windowId)).toEqual({ 'My project': 2 });

    await testPage.evaluate(async id => {
      const [, , third] = await chrome.tabs.query({ windowId: id });
      await chrome.tabs.update(third.id, { pinned: true });
    }, windowId);
    await send(testPage, { action: 'executeRule', ruleId: 'closing' });
    await expect.poll(() => testPage.evaluate(async id => (await chrome.tabs.query({ windowId: id })).length, windowId)).toBe(isProtected ? 2 : 1);
    await testPage.evaluate(id => chrome.windows.remove(id), windowId);
  }
});

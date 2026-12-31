/**
 * The rule list and the rule editor of the dashboard change what the user changes, and nothing else.
 */

import { test, expect } from './fixtures/extension.js';
import { send, openDashboard, startWebsite } from './fixtures/pages.js';

let website;

test.beforeAll(async () => { website = await startWebsite(); });
test.afterAll(() => website.stop());

test.beforeEach(async ({ testPage }) => {
  await send(testPage, { action: 'clearAllData' });
  await send(testPage, { action: 'updateRules', rules: [] });
});

const readRules = page => send(page, { action: 'getRules' });
const card = (page, name) => page.locator('.rule-card', { has: page.locator('h3', { hasText: name }) });
const edit = (page, name) => card(page, name).locator('[data-action="edit"]').click();

const createRule = (name, extra = {}) => ({
  name,
  enabled: false,
  when: { all: [{ subject: 'url', operator: 'contains', value: '127.0.0.1' }] },
  then: [{ type: 'pin' }],
  trigger: { type: 'manual' },
  ...extra
});

async function addRules(page, ...rules) {
  for (const rule of rules) await send(page, { action: 'addRule', rule });
}

/** Saves the rule in the editor, which closes it */
async function save(page) {
  await page.click('#saveRuleBtn');
  await expect(page.locator('#ruleModal')).toBeHidden();
}

test('saving a rule that was not changed leaves it as it was', async ({ testPage, context, extensionId }) => {
  const rules = [
    createRule('Minutes', {
      description: 'My notes', flags: { includePinned: true },
      when: { any: [{ subject: 'age', operator: 'gt', value: '30m' }, { none: [{ subject: 'title', operator: 'contains', value: 'say "hi" <b>' }] }] },
      then: [{ type: 'snooze', until: '3d' }],
      trigger: { type: 'repeat', repeat_every: '24h' }
    }),
    createRule('No type', { trigger: { repeat_every: '45m' } }),
    createRule('Once', { trigger: { type: 'once', once_at: '2040-01-02T03:04:05.678Z' } }),
    createRule('Not in the editor', { when: { all: [{ subject: 'url', operator: 'in', value: ['a', 'b'] }] } })
  ];
  await addRules(testPage, ...rules);
  const before = await readRules(testPage);

  const dashboard = await openDashboard(context, extensionId, 'rules');
  for (const { name } of rules) {
    await edit(dashboard, name);
    await expect(dashboard.locator('#ruleName')).toHaveValue(name);
    await save(dashboard);
  }

  const withoutTime = list => list.map(rule => ({ ...rule, updatedAt: 0 })).sort((a, b) => a.priority - b.priority);
  expect(withoutTime(await readRules(testPage))).toEqual(withoutTime(before));
  await dashboard.close();
});

test('a template is added switched off, and can be edited and saved without losing anything', async ({ testPage, context, extensionId }) => {
  const dashboard = await openDashboard(context, extensionId, 'rules');
  await dashboard.click('#addRuleBtn');
  await dashboard.locator('.rule-template [data-action="add"]').first().click();
  await expect(dashboard.locator('.rule-card')).toHaveCount(1);
  await expect(dashboard.locator('.rule-card .rule-switch input')).not.toBeChecked();
  await expect(dashboard.locator('.notification')).toContainText('switched off');
  const [before] = await readRules(testPage);
  expect(before.enabled).toBe(false);

  await dashboard.locator('.rule-card [data-action="edit"]').click();
  await dashboard.fill('#ruleName', 'Renamed');
  await save(dashboard);
  await expect(card(dashboard, 'Renamed')).toBeVisible();

  const [after] = await readRules(testPage);
  expect({ ...after, updatedAt: 0, name: before.name }).toEqual({ ...before, updatedAt: 0 });
  await dashboard.close();
});

test('a change that was made elsewhere stays when the dashboard changes something', async ({ testPage, context, extensionId }) => {
  await addRules(testPage, createRule('First'), createRule('Second'), createRule('Third'));
  const dashboard = await openDashboard(context, extensionId, 'rules');
  await expect(dashboard.locator('.rule-card')).toHaveCount(3);

  const rules = await readRules(testPage);
  const second = rules.find(rule => rule.name === 'Second');
  await send(testPage, { action: 'updateRule', ruleId: second.id, updates: { name: 'Changed elsewhere' } });
  await send(testPage, { action: 'deleteRule', ruleId: rules.find(rule => rule.name === 'Third').id });
  await card(dashboard, 'First').locator('.rule-switch').click();
  await expect(dashboard.locator('.rule-card')).toHaveCount(2);

  expect((await readRules(testPage)).map(({ name, enabled }) => ({ name, enabled }))).toEqual([
    { name: 'First', enabled: true }, { name: 'Changed elsewhere', enabled: false }
  ]);
  await dashboard.close();
});

test('the order that rules are dragged into is kept', async ({ testPage, context, extensionId }) => {
  await addRules(testPage, createRule('First'), createRule('Second'), createRule('Third'));
  const dashboard = await openDashboard(context, extensionId, 'rules');
  const names = dashboard.locator('.rule-card h3');
  await expect(names).toHaveText(['First', 'Second', 'Third']);

  await card(dashboard, 'Third').locator('.rule-drag-handle').hover();
  await dashboard.mouse.down();
  const target = await card(dashboard, 'First').boundingBox();
  await dashboard.mouse.move(target.x + 30, target.y + 40, { steps: 5 });
  await dashboard.mouse.move(target.x + 30, target.y + 4, { steps: 5 });
  await dashboard.mouse.up();

  await expect(names).toHaveText(['Third', 'First', 'Second']);
  await expect.poll(async () => (await readRules(testPage)).sort((a, b) => a.priority - b.priority).map(rule => rule.name))
    .toEqual(['Third', 'First', 'Second']);
  await dashboard.reload();
  await dashboard.click('.nav-item[data-view="rules"]');
  await expect(names).toHaveText(['Third', 'First', 'Second']);
  await dashboard.close();
});

test('"Move to window" moves the tabs to one new window', async ({ testPage, context, extensionId }) => {
  const tabIds = await testPage.evaluate(async base => {
    const tabs = [];
    for (const n of [1, 2, 3]) tabs.push(await chrome.tabs.create({ url: `${base}/${n}`, active: false }));
    await chrome.tabGroups.update(await chrome.tabs.group({ tabIds: tabs.slice(0, 2).map(tab => tab.id) }), { title: 'Pair' });
    return tabs.map(tab => tab.id);
  }, website.base);
  const readTabs = () => testPage.evaluate(ids => Promise.all(ids.map(id => chrome.tabs.get(id))), tabIds);
  await expect.poll(async () => (await readTabs()).every(tab => tab.status === 'complete')).toBe(true);
  await addRules(testPage, createRule('Mover'));

  const dashboard = await openDashboard(context, extensionId, 'rules');
  await edit(dashboard, 'Mover');
  await dashboard.click('#actionsContainer .remove-action');
  await dashboard.click('#addActionBtn');
  await expect(dashboard.locator('.action-modal')).toBeVisible();
  await dashboard.keyboard.press('Escape'); // Closes the dialog on top, and not the editor
  await expect(dashboard.locator('.action-modal')).toHaveCount(0);
  await expect(dashboard.locator('#ruleModal')).toBeVisible();
  await dashboard.click('#addActionBtn');
  await dashboard.selectOption('#newActionType', 'move_to_window');
  await dashboard.click('.add-action-confirm');
  await save(dashboard);

  const [{ id: ruleId, windowId }] = [{ ...(await readRules(testPage))[0], windowId: (await readTabs())[0].windowId }];
  const countWindows = () => testPage.evaluate(async () => (await chrome.windows.getAll()).length);
  const windowsBefore = await countWindows();
  await card(dashboard, 'Mover').locator('[data-action="run"]').click();
  await expect.poll(async () => new Set((await readTabs()).map(tab => tab.windowId)).has(windowId)).toBe(false);

  const moved = await readTabs();
  expect(new Set(moved.map(tab => tab.windowId)).size).toBe(1);
  expect(moved[0].groupId).toBe(moved[1].groupId);
  expect(moved.map(tab => tab.groupId === -1)).toEqual([false, false, true]);
  expect(await countWindows()).toBe(windowsBefore + 1);

  await send(testPage, { action: 'executeRule', ruleId }); // Once more: nothing left to move
  expect(await countWindows()).toBe(windowsBefore + 1);
  expect((await readTabs()).map(tab => tab.windowId)).toEqual(moved.map(tab => tab.windowId));
  await testPage.evaluate(ids => chrome.tabs.remove(ids), tabIds);
  await dashboard.close();
});

test.describe('"Create Rule" in the right-click menu', () => {
  /** Chooses an item of the menu on a page, and finishes the rule with the action "Close" */
  async function createFromMenu({ testPage, context, extensionId }, menuItemId, path) {
    const tab = await testPage.evaluate(async url => (await chrome.tabs.query({})).find(t => t.url === url), website.base + path);
    const dashboard = await openDashboard(context, extensionId, 'rules');
    await context.serviceWorkers()[0].evaluate(([id, clicked]) => chrome.contextMenus.onClicked.dispatch({ menuItemId: id }, clicked), [menuItemId, tab]);

    await expect(dashboard.locator('#ruleModal')).toBeVisible();
    await expect(dashboard.locator('#ruleModal .subject-select')).toHaveCount(1); // Can be edited
    await expect(dashboard.locator('#triggerType')).toHaveValue('immediate');
    await dashboard.click('#addActionBtn');
    await dashboard.selectOption('#newActionType', 'close');
    await dashboard.click('.add-action-confirm');
    await save(dashboard);
    await dashboard.close();
    return (await readRules(testPage))[0].id;
  }

  const openPages = (page, urls) => page.evaluate(async list => {
    const tabs = await Promise.all(list.map(url => chrome.tabs.create({ url, active: false })));
    await Promise.all(tabs.map(async ({ id }) => {
      while ((await chrome.tabs.get(id)).status !== 'complete') await new Promise(resolve => setTimeout(resolve, 50));
    }));
  }, urls);

  test('shows the dashboard if that is open in another window', async ({ testPage, context, extensionId }) => {
    const { dashboardId, windowId, page } = await testPage.evaluate(async ([url, dashboardUrl]) => {
      const { id: dashboardWindow, tabs } = await chrome.windows.create({ url: dashboardUrl });
      await chrome.tabs.create({ windowId: dashboardWindow, url: 'about:blank' });
      const other = await chrome.windows.create({ url, focused: true });
      return { dashboardId: tabs[0].id, windowId: dashboardWindow, page: { ...other.tabs[0], url } };
    }, [`${website.base}/shop/1`, `chrome-extension://${extensionId}/dashboard/dashboard.html`]);
    const isShown = () => testPage.evaluate(async ([tabId, id]) => {
      const [{ active }, { focused }] = await Promise.all([chrome.tabs.get(tabId), chrome.windows.get(id)]);
      return active && focused;
    }, [dashboardId, windowId]);
    const clickMenu = () => context.serviceWorkers()[0].evaluate(
      clicked => chrome.contextMenus.onClicked.dispatch({ menuItemId: 'create-rule-for-domain' }, clicked), page
    );
    const getDashboard = () => context.pages().find(p => p.url().includes('dashboard.html'));
    await expect.poll(() => getDashboard()?.evaluate(() => document.readyState)).toBe('complete');
    expect(await isShown()).toBe(false);

    await clickMenu();
    await expect.poll(isShown).toBe(true);
    await expect(getDashboard().locator('#ruleModal')).toBeVisible();

    // Also if Chrome has suspended it
    await testPage.evaluate(async ([tabId, id]) => {
      const [, blank] = await chrome.tabs.query({ windowId: id });
      await chrome.tabs.update(blank.id, { active: true });
      await chrome.tabs.discard(tabId);
    }, [dashboardId, windowId]);
    await clickMenu();
    await expect.poll(() => getDashboard()?.locator('#ruleModal').isVisible()).toBe(true);
    await testPage.evaluate(async ids => { for (const id of ids) await chrome.windows.remove(id); }, [windowId, page.windowId]);
  });

  for (const [item, matching] of [['create-rule-for-domain', ['/shop/1', '/shop/1?b', '/other']], ['create-rule-for-url', ['/shop/1', '/shop/1?b']]]) {
    test(`${item} makes a rule for the right tabs`, async ({ testPage, context, extensionId }) => {
      const paths = ['/shop/1', '/shop/1?b', '/other'];
      const elsewhere = `${website.base.replace('127.0.0.1', 'localhost')}/shop/1?from=127.0.0.1`;
      await openPages(testPage, [...paths.map(path => website.base + path), elsewhere]);

      const ruleId = await createFromMenu({ testPage, context, extensionId }, item, '/shop/1');
      const { affectedTabs } = await send(testPage, { action: 'previewRule', ruleId });

      expect(affectedTabs.map(tab => tab.url).sort()).toEqual(matching.map(path => website.base + path).sort());
      await testPage.evaluate(async () => chrome.tabs.remove((await chrome.tabs.query({ url: ['http://127.0.0.1/*', 'http://localhost/*'] })).map(tab => tab.id)));
    });
  }
});

/**
 * What the screens show and in which order: no internal details, nothing that sticks out of its
 * place, and the button that is most likely wanted stands out.
 */

import { test, expect } from './fixtures/extension.js';
import { send, openDashboard, openExtensionPage, startWebsite } from './fixtures/pages.js';

let website;

test.beforeAll(async () => {
  website = await startWebsite();
});

test.beforeEach(async ({ testPage }) => {
  await send(testPage, { action: 'clearAllData' });
});

test.afterAll(() => website.stop());

const openTabs = (page, paths) => page.evaluate(async urls => {
  const { id } = await chrome.windows.create({ url: urls, focused: false });
  const isLoaded = async () => (await chrome.tabs.query({ windowId: id })).every(tab => tab.status === 'complete' && tab.url);
  while (!await isLoaded()) await new Promise(resolve => setTimeout(resolve, 50));
  return { windowId: id, tabIds: (await chrome.tabs.query({ windowId: id })).map(tab => tab.id) };
}, paths.map(path => `${website.base}${path}`));

const box = locator => locator.evaluate(element => element.getBoundingClientRect().toJSON());
const texts = async locator => (await locator.allTextContents()).map(text => text.trim());

test.describe('Popup', () => {
  test('"Try Collections" is for users without collections, and stays away once dismissed', async ({ testPage, context, extensionId }) => {
    const popup = await openExtensionPage(context, extensionId, 'popup/popup.html');
    const banner = popup.locator('#collectionsBanner');
    const load = async () => {
      await popup.reload();
      await expect(popup.locator('#tasksDetail')).toContainText('0 open'); // The collections are counted before the tasks
      await popup.waitForTimeout(300);
    };
    await expect(banner).toBeVisible();

    await send(testPage, { action: 'createCollection', params: { name: 'Work' } });
    await load();
    await expect(popup.locator('#collectionsCount')).toHaveText('1');
    await expect(banner).toBeHidden();

    await send(testPage, { action: 'clearAllData' });
    await load();
    await expect(banner).toBeVisible();
    await popup.click('#bannerClose');
    await expect(banner).toBeHidden();
    await load();
    await expect(banner).toBeHidden();
    await popup.close();
  });
});

test.describe('Dashboard', () => {
  test('another view can be opened while the overview is still loading', async ({ context, extensionId }) => {
    const page = await context.newPage();
    await page.addInitScript(() => {
      const sendMessage = chrome.runtime.sendMessage;
      chrome.runtime.sendMessage = message => (message.action === 'getStatistics' ? new Promise(() => {}) : sendMessage.call(chrome.runtime, message));
    });
    await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html`);
    await expect(page.locator('#overview')).toBeVisible();
    await page.click('.nav-item[data-view="history"]');
    await expect(page.locator('#history .empty-state')).toBeVisible();
    await expect(page.locator('#overview')).toBeHidden();

    await page.goto('about:blank');
    await page.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#rules`); // As from a notification
    await expect(page.locator('#rules')).toBeVisible();
    await expect(page.locator('.nav-item.active')).toHaveAttribute('data-view', 'rules');
    await page.close();
  });

  test('a snoozed tab says which rule snoozed it, and no internal text', async ({ testPage, context, extensionId }) => {
    const { tabIds } = await openTabs(testPage, ['/right-click', '/by-rule', '/stays']);
    await send(testPage, { action: 'snoozeTabs', tabIds: [tabIds[0]], minutes: 60, reason: 'context_menu_tomorrow' });
    await send(testPage, { action: 'snoozeTabs', tabIds: [tabIds[1]], minutes: 60, reason: 'rule: Old Articles' });

    const dashboard = await openDashboard(context, extensionId, 'snoozed');
    const card = path => dashboard.locator('.tab-card', { hasText: `${website.base}${path}` });
    await expect(card('/by-rule').locator('.snooze-reason')).toHaveText('Rule: Old Articles');
    await expect(card('/right-click')).toBeVisible();
    await expect(card('/right-click').locator('.snooze-reason')).toHaveCount(0);
    // No empty space where the cards of open tabs have their details
    const [outer, buttons] = [await box(card('/right-click')), await box(card('/right-click').locator('.tab-actions'))];
    expect(outer.bottom - buttons.bottom).toBeLessThan(20);
    await dashboard.close();
    await testPage.evaluate(id => chrome.tabs.remove(id), tabIds[2]);
  });

  test('a collection card has no internal details, and Delete is last', async ({ testPage, context, extensionId }) => {
    const { windowId } = await openTabs(testPage, ['/one', '/two']);
    const { collection } = await send(testPage, { action: 'captureWindow', windowId, metadata: { name: 'Research' } });

    const dashboard = await openDashboard(context, extensionId, 'collections');
    const card = dashboard.locator(`.collection-card[data-collection-id="${collection.id}"]`);
    await expect(card).toBeVisible();
    await expect(card).not.toContainText(String(windowId));
    await expect(card).not.toContainText('Pending');
    expect(await texts(card.locator('.collection-actions button'))).toEqual(['Focus Window', 'Close', 'Details', 'Edit', 'Export', 'Delete']);

    // The details are there at once, so nothing has to say that they are loading
    await card.locator('[data-action="view-details"]').click();
    await expect(dashboard.locator('.details-grid')).toBeVisible();
    await expect(dashboard.locator('.details-grid')).not.toContainText(String(windowId));
    await expect(dashboard.locator('.notification')).toHaveCount(0);
    await dashboard.close();

    const panel = await openExtensionPage(context, extensionId, 'sidepanel/panel.html');
    const panelCard = panel.locator('.collection-card');
    await expect(panelCard).toBeVisible();
    await expect(panelCard).not.toContainText(String(windowId));
    await expect(panelCard.locator('button').last()).toContainText('Delete');
    await panelCard.locator('[data-action="view-details"]').click();
    await expect(panel.locator('[data-status="last-sync"]')).toHaveText('Just now');
    await expect(panel.locator('.sync-status-row')).toHaveCount(1);
    await panel.close();
    await testPage.evaluate(id => chrome.windows.remove(id), windowId);
  });

  test('groups show their color, and grouping is the highlighted button', async ({ testPage, context, extensionId }) => {
    const { windowId } = await openTabs(testPage, ['/one', '/two']);
    await testPage.evaluate(async id => {
      const tabIds = (await chrome.tabs.query({ windowId: id })).map(tab => tab.id);
      const groupId = await chrome.tabs.group({ tabIds, createProperties: { windowId: id } });
      await chrome.tabGroups.update(groupId, { title: 'Docs', color: 'green' });
    }, windowId);

    const dashboard = await openDashboard(context, extensionId, 'groups');
    const card = dashboard.locator('.group-card', { hasText: 'Docs' });
    await expect(card.locator('.group-color')).toHaveCSS('background-color', 'rgb(24, 128, 56)');
    await expect(card.locator('.group-actions')).toHaveCSS('border-top-width', '0px'); // The rule editor has a line there
    await expect(dashboard.locator('#groupByDomain')).toHaveClass(/btn-primary/);
    await expect(dashboard.locator('#ungroupAll')).toHaveClass(/btn-secondary/);
    await dashboard.close();
    await testPage.evaluate(id => chrome.windows.remove(id), windowId);
  });

  test('the title of All Tabs stays in one line, and one tab is not "tabs"', async ({ testPage, context, extensionId }) => {
    const { windowId } = await openTabs(testPage, ['/one', '/two']);
    const dashboard = await openDashboard(context, extensionId, 'tabs');
    for (const width of [1360, 1000]) {
      await dashboard.setViewportSize({ width, height: 850 });
      expect((await box(dashboard.locator('#tabs h1'))).height).toBeLessThan(50);
      const header = await box(dashboard.locator('#tabs .view-header'));
      expect((await box(dashboard.locator('#tabs .header-actions'))).right).toBeLessThanOrEqual(header.right + 1);
    }
    await dashboard.locator('.tab-card .tab-checkbox').nth(0).click();
    await expect(dashboard.locator('#selectedCount')).toHaveText('1 tab selected');
    await dashboard.locator('.tab-card .tab-checkbox').nth(1).click();
    await expect(dashboard.locator('#selectedCount')).toHaveText('2 tabs selected');
    await dashboard.close();
    await testPage.evaluate(id => chrome.windows.remove(id), windowId);
  });

  test('rules have a gap between them, and their names are on the left', async ({ testPage, context, extensionId }) => {
    const rule = { enabled: false, when: { all: [{ subject: 'url', operator: 'contains', value: 'x' }] }, then: [{ action: 'close' }], trigger: { type: 'immediate' } };
    await send(testPage, { action: 'addRule', rule: { ...rule, id: 'a', name: 'First' } });
    await send(testPage, { action: 'addRule', rule: { ...rule, id: 'b', name: 'Second' } });
    const dashboard = await openDashboard(context, extensionId, 'rules');
    const cards = dashboard.locator('.rule-card');
    await expect(cards).toHaveCount(2);
    const [first, second] = [await box(cards.nth(0)), await box(cards.nth(1))];
    expect(second.top - first.bottom).toBeGreaterThanOrEqual(8);
    expect((await box(cards.nth(0).locator('h3'))).left - first.left).toBeLessThan(80);
    await dashboard.close();
  });

  test('conditions fit into the rule editor, also in nested groups', async ({ context, extensionId }) => {
    const dashboard = await openDashboard(context, extensionId, 'rules');
    await dashboard.click('#addRuleDropdown');
    await dashboard.click('#addCustomRuleBtn');
    const editor = dashboard.locator('#ruleModal');
    await editor.locator('.add-group').click();
    await editor.locator('.condition-group[data-depth="1"] .add-group').click();
    await editor.locator('.subject-select').first().selectOption('last_access');
    await expect(editor.locator('.condition-row')).toHaveCount(3);

    const problems = await editor.evaluate(modal => [...modal.querySelectorAll('.condition-row')].flatMap(row => {
      const outer = row.getBoundingClientRect();
      const parts = [...row.children].map(part => ({ name: part.className, ...part.getBoundingClientRect().toJSON() }));
      return [
        ...parts.filter(part => part.right > outer.right || part.bottom > outer.bottom).map(part => `${part.name} sticks out`),
        ...(outer.height > 70 ? [`a row is ${outer.height}px high`] : [])
      ];
    }));
    expect(problems).toEqual([]);
    await dashboard.close();
  });

  test('Top Domains says so if there is no website to show', async ({ testPage, context, extensionId }) => {
    const dashboard = await openDashboard(context, extensionId, 'overview');
    await expect(dashboard.locator('#domainsEmpty')).toBeVisible();
    const { windowId } = await openTabs(testPage, ['/one']);
    await dashboard.reload();
    await expect(dashboard.locator('#domainsEmpty')).toBeHidden();
    await dashboard.close();
    await testPage.evaluate(id => chrome.windows.remove(id), windowId);
  });
});

test.describe('Settings', () => {
  test('the button that deletes everything is the red one, and the last', async ({ context, extensionId }) => {
    const options = await openExtensionPage(context, extensionId, 'options/options.html');
    await options.click('[data-tab="data"]');
    const buttons = options.locator('#data .settings-section').first().locator('button');
    expect(await texts(buttons)).toEqual(['Clear History', 'Reset to Defaults', 'Clear All Data']);
    expect(await buttons.evaluateAll(all => all.map(button => button.classList.contains('btn-danger')))).toEqual([false, false, true]);
    await options.close();
  });
});

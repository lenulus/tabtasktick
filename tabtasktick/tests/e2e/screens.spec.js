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
      await expect(popup.locator('#collectionsCount')).not.toHaveText('-'); // It is decided before that whether there is a bar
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
    await dashboard.click('#addRuleBtn');
    await dashboard.click('#addCustomRuleBtn');
    const editor = dashboard.locator('#ruleModal');
    await editor.locator('.add-group').click();
    await editor.locator('.condition-group[data-depth="1"] .add-group').click();
    await editor.locator('.subject-select').first().selectOption('last_access');
    await expect(editor.locator('.condition-row')).toHaveCount(3);

    const problems = await editor.evaluate(modal => [...modal.querySelectorAll('.condition-row')].flatMap(row => {
      const outer = row.getBoundingClientRect();
      const parts = [...row.children].filter(part => part.offsetParent).map(part => ({ name: part.className, ...part.getBoundingClientRect().toJSON() }));
      return [
        ...parts.filter(part => part.right > outer.right || part.bottom > outer.bottom).map(part => `${part.name} sticks out`),
        ...(outer.height > 70 ? [`a row is ${outer.height}px high`] : [])
      ];
    }));
    expect(problems).toEqual([]);
    expect((await box(editor.locator('.value-duration-unit'))).width).toBeGreaterThan(90); // "minutes" can be read

    await editor.locator('.subject-select').first().selectOption('time_playing');
    const [row, hint] = [await box(editor.locator('.condition-row').first()), await box(editor.locator('.condition-hint').first())];
    expect(hint.width).toBeGreaterThan(row.width - 40); // Below the fields, not beside them
    await dashboard.close();
  });

  test('the numbers on the overview are never three in a row and one below', async ({ context, extensionId }) => {
    const dashboard = await openDashboard(context, extensionId, 'overview');
    for (const [width, cardsPerRow] of [[1920, [4]], [1360, [4]], [1160, [4]], [1100, [4]], [850, [2, 2]], [780, [2, 2]]]) {
      await dashboard.setViewportSize({ width, height: 850 });
      const tops = await dashboard.locator('.stat-card').evaluateAll(cards => cards.map(card => card.offsetTop));
      expect([...new Set(tops)].map(top => tops.filter(value => value === top).length)).toEqual(cardsPerRow);
    }
    await dashboard.close();
  });

  test('the numbers are at the top of the overview, and what the rules did is next to the recent activity', async ({ testPage, context, extensionId }) => {
    await testPage.evaluate(() => {
      const [day, time] = [new Date(), Date.now()];
      const key = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(part => String(part).padStart(2, '0')).join('-');
      return chrome.storage.local.set({ ruleResults: { [key]: { [`rule-${time}`]: { name: 'Close old tabs', counts: { close: 4 } } } } });
    });
    const { windowId } = await openTabs(testPage, ['/same', '/same', '/one', '/two']);
    const dashboard = await openDashboard(context, extensionId, 'overview');
    await expect(dashboard.locator('#rulesWeek')).toContainText('closed 4 tabs');
    await expect(dashboard.locator('.health-card')).toHaveCount(2);
    // All at once: the page slides in when it is opened
    const measure = () => dashboard.evaluate(() => {
      const [numbers, charts, activity, week, ...cards] = ['.stats-container', '.charts-container', '#recentActivity', '#rulesWeek', '.health-card']
        .flatMap(selector => [...document.querySelectorAll(selector)])
        .map(element => (element.closest('.activity-section') ?? element).getBoundingClientRect().toJSON());
      return { numbers, charts, activity, week, cards };
    });

    for (const [width, height, cardsPerRow] of [[2560, 1300, 2], [1280, 720, 1]]) {
      await dashboard.setViewportSize({ width, height });
      const { numbers, charts, activity, week, cards } = await measure();
      expect(numbers.bottom).toBeLessThan(200);
      expect(cards[0].top).toBeGreaterThan(numbers.bottom);
      expect(cards.filter(({ top }) => top === cards[0].top)).toHaveLength(cardsPerRow);
      expect(activity.top).toBeGreaterThan(charts.bottom);
      expect(week.top).toBe(activity.top);
      expect(week.left).toBeGreaterThan(activity.right);
    }
    await dashboard.close();
    await testPage.evaluate(id => chrome.windows.remove(id), windowId);
  });

  test('every view starts at the top, also when it is opened by its address or with Back', async ({ testPage, context, extensionId }) => {
    const { windowId } = await openTabs(testPage, Array.from({ length: 12 }, (_, number) => `/scroll-${number}`));
    const dashboard = await openDashboard(context, extensionId, 'overview');
    await dashboard.setViewportSize({ width: 1360, height: 250 });
    await dashboard.addStyleTag({ content: '.view { min-height: 1000px }' }); // Each view is long enough to scroll
    const views = await dashboard.locator('.nav-item[data-view]').evaluateAll(items => items.map(item => item.dataset.view));
    expect(views).toContain('tabs');
    const content = dashboard.locator('.main-content');
    const getPosition = async view => {
      await expect(dashboard.locator(`#${view}`)).toBeVisible();
      await dashboard.waitForTimeout(400); // Until the view has slid in and has its content
      return content.evaluate(element => [element.scrollHeight > element.clientHeight + 40, element.scrollTop]);
    };
    const scrollDown = () => content.evaluate(element => { element.scrollTop = 100; });

    for (const view of views) {
      await scrollDown();
      await dashboard.click(`.nav-item[data-view="${view}"]`);
      expect([view, ...await getPosition(view)]).toEqual([view, true, 0]);
    }

    await scrollDown();
    await dashboard.goBack();
    const previous = views.at(-2);
    expect([previous, ...await getPosition(previous)]).toEqual([previous, true, 0]);

    for (const view of ['tabs', 'export-import']) {
      await dashboard.goto('about:blank');
      await dashboard.goto(`chrome-extension://${extensionId}/dashboard/dashboard.html#${view}`);
      expect([view, ...await getPosition(view)]).toEqual([view, true, 0]);
    }
    await dashboard.close();
    await testPage.evaluate(id => chrome.windows.remove(id), windowId);
  });

  test('collections scroll with the page', async ({ testPage, context, extensionId }) => {
    for (let number = 1; number <= 12; number++) await send(testPage, { action: 'createCollection', params: { name: `Collection ${number}` } });
    const dashboard = await openDashboard(context, extensionId, 'collections');
    await expect(dashboard.locator('.collection-card')).toHaveCount(12);
    expect(await dashboard.evaluate(() => [...document.querySelectorAll('.main-content, .main-content *')]
      .filter(element => element.scrollHeight > element.clientHeight && /auto|scroll/.test(window.getComputedStyle(element).overflowY))
      .map(element => element.className))).toEqual(['main-content']);
    await dashboard.close();
  });

  test('snoozed tabs are in the order in which they wake, also in the popup', async ({ testPage, context, extensionId }) => {
    const { tabIds } = await openTabs(testPage, ['/later', '/tomorrow', '/soon', '/stays']);
    const wakeTimes = [Date.now() + 10 * 24 * 3600000, new Date().setHours(24 + 23), Date.now() + 30 * 60000];
    for (const [index, snoozeUntil] of wakeTimes.entries()) {
      const { operations } = await send(testPage, { action: 'detectSnoozeOperations', tabIds: [tabIds[index]] });
      await send(testPage, { action: 'executeSnoozeOperations', operations, snoozeUntil });
    }

    const dashboard = await openDashboard(context, extensionId, 'snoozed');
    await expect(dashboard.locator('.timeline-time')).toHaveText(['Within 1 hour', 'Tomorrow', 'Later']);
    await expect(dashboard.locator('.timeline-section .tab-url')).toHaveText([/soon/, /tomorrow/, /later/]);
    await dashboard.close();

    const popup = await openExtensionPage(context, extensionId, 'popup/popup.html');
    await expect(popup.locator('.snoozed-group-header .group-title')).toHaveText(['Within 1 hour', 'Tomorrow', 'Later']);
    await popup.close();
    await testPage.evaluate(id => chrome.tabs.remove(id), tabIds[3]);
  });

  test('a new task is called a new task, and only tasks with linked tabs can open them', async ({ testPage, context, extensionId }) => {
    const tabReferences = [{ tabId: null, url: `${website.base}/linked`, title: 'Linked', chromeTabId: -1 }];
    await send(testPage, { action: 'createTask', params: { summary: 'With a tab', tabReferences } });
    await send(testPage, { action: 'createTask', params: { summary: 'Without' } });

    const dashboard = await openDashboard(context, extensionId, 'tasks');
    const title = dashboard.locator('#taskDetailModal h3');
    await dashboard.click('#createNewTask');
    await expect(title).toHaveText('New Task');
    await dashboard.click('#cancelTaskDetailBtn');

    for (const [button, item] of [['#tasksViewKanban', '.kanban-card'], ['#tasksViewList', '.task-row']]) {
      await dashboard.click(button);
      await expect(dashboard.locator(item, { hasText: 'With a tab' }).locator('[data-action="open-tabs"]')).toHaveCount(1);
      await expect(dashboard.locator(item, { hasText: 'Without' }).locator('[data-action="open-tabs"]')).toHaveCount(0);
    }
    await dashboard.locator('.task-row', { hasText: 'Without' }).hover();
    await dashboard.locator('.task-row', { hasText: 'Without' }).locator('[data-action="edit"]').click();
    await expect(title).toHaveText('Task Details');
    await dashboard.close();
  });

  test('pages of extensions show no internal ID, and the history no internal words', async ({ testPage, context, extensionId }) => {
    const ownTab = await testPage.evaluate(() => chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html'), active: false }));
    const dashboard = await openDashboard(context, extensionId, 'tabs');
    await expect(dashboard.locator(`.tab-card[data-tab-id="${ownTab.id}"] .tab-url`)).toHaveText('TabTaskTick');
    await expect(dashboard.locator('#tabsGrid')).not.toContainText(extensionId);

    const { ruleId } = await send(testPage, { action: 'addRule', rule: { name: 'eBay', enabled: false, when: { all: [] }, then: [{ action: 'close' }], trigger: {} } });
    await send(testPage, { action: 'snoozeTabs', tabIds: [ownTab.id], minutes: 60 });
    await send(testPage, { action: 'deleteRule', ruleId });
    await dashboard.click('.nav-item[data-view="history"]');
    await expect(dashboard.locator('.history-action')).toHaveText([/^\s*Deleted rule: eBay\s/, /^\s*Snoozed 1 tab\s*$/]);
    await dashboard.close();
  });

  test('the charts show their numbers when the mouse is on them', async ({ testPage, context, extensionId }) => {
    const { windowId } = await openTabs(testPage, ['/one']);
    const dashboard = await openDashboard(context, extensionId, 'overview');
    const errors = [];
    dashboard.on('pageerror', error => errors.push(error.message));

    for (const id of ['activityChart', 'domainsChart']) {
      await expect(async () => { // The charts move down while the page is loading
        const position = await dashboard.evaluate(id => {
          const { x, y } = window.Chart.getChart(id).getDatasetMeta(0).data[0].tooltipPosition(true);
          return { x, y };
        }, id);
        await dashboard.hover('h1:visible');
        await dashboard.hover(`#${id}`, { position });
        await expect.poll(() => dashboard.evaluate(id => window.Chart.getChart(id).tooltip.opacity, id), { timeout: 1000 }).toBe(1);
      }).toPass({ timeout: 10000 });
    }
    expect(errors).toEqual([]);
    await dashboard.close();
    await testPage.evaluate(id => chrome.windows.remove(id), windowId);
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

test.describe('Side panel', () => {
  test('buttons are in one line, and only tasks with linked tabs can open them', async ({ testPage, context, extensionId }) => {
    const { collection } = await send(testPage, { action: 'createCollection', params: { name: 'Research' } });
    const tabReferences = [{ tabId: null, url: `${website.base}/linked`, title: 'Linked', chromeTabId: -1 }];
    await send(testPage, { action: 'createTask', params: { summary: 'With a tab', collectionId: collection.id, tabReferences } });
    await send(testPage, { action: 'createTask', params: { summary: 'Without', collectionId: collection.id } });

    const panel = await openExtensionPage(context, extensionId, 'sidepanel/panel.html');
    await panel.setViewportSize({ width: 400, height: 850 });
    await panel.click('#view-tasks-btn');
    const buttons = summary => panel.locator('.task-card', { hasText: summary }).locator('.task-actions button');
    await expect(buttons('With a tab')).toHaveText(['Open Tabs', 'Mark Fixed', 'Edit', 'Delete']);
    await expect(buttons('Without')).toHaveText(['Mark Fixed', 'Edit', 'Delete']);

    const rowsOf = locator => locator.evaluateAll(all => new Set(all.map(element => element.offsetTop)).size);
    const linesOf = locator => locator.evaluateAll(all => all.map(element => Math.round(element.clientHeight / 24)));
    expect(await rowsOf(buttons('With a tab'))).toBe(1);
    expect(await linesOf(panel.locator('#create-task-btn, #import-collections-btn'))).toEqual([1, 1]);
    const [select, arrow] = [await box(panel.locator('#sort-by-select')), await box(panel.locator('#sort-direction-toggle'))];
    expect(arrow.left).toBeGreaterThan(select.right);
    expect((arrow.top + arrow.bottom) / 2).toBeCloseTo((select.top + select.bottom) / 2, 0);

    await panel.locator('.task-card', { hasText: 'Without' }).locator('[data-action="view-collection"]').click();
    await expect(panel.locator('.collection-header-detail')).toContainText('Research');
    await expect(panel.locator('.task-card-detail', { hasText: 'With a tab' }).locator('[data-action="open-task-tabs"]')).toHaveCount(1);
    await expect(panel.locator('.task-tabs-preview div')).toHaveText(['→ Linked']);
    await expect(panel.locator('.task-card-detail', { hasText: 'Without' }).locator('[data-action="open-task-tabs"]')).toHaveCount(0);
    await panel.close();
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

  test('About links to the website, which is also the homepage that Chrome shows', async ({ context, extensionId }) => {
    const options = await openExtensionPage(context, extensionId, 'options/options.html');
    await options.click('[data-tab="about"]');
    const links = options.locator('#about .links a');
    expect(await texts(links)).toEqual(['Website', 'GitHub', 'Report Issue']);
    const homepage = await options.evaluate(() => chrome.runtime.getManifest().homepage_url);
    await expect(links.first()).toHaveAttribute('href', homepage);
    await options.close();
  });
});

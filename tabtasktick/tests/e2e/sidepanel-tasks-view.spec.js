import { test, expect } from './fixtures/extension.js';
import { startWebsite } from './fixtures/pages.js';

let website;
test.beforeAll(async () => { website = await startWebsite(); });
test.afterAll(() => website.stop());

test.describe('Side Panel - Tasks View', () => {

  test('tasks view shows empty state when no tasks exist', async ({ page, extensionId }) => {
    // Navigate to the side panel
    await page.goto(`chrome-extension://${extensionId}/sidepanel/panel.html`);

    // Wait for page to load
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(1000);

    // Click Tasks tab
    const tasksBtn = page.locator('#view-tasks-btn');
    await expect(tasksBtn).toBeVisible();
    await tasksBtn.click();

    // Wait for view to switch
    await page.waitForTimeout(500);

    // Check that tasks view is visible
    const tasksView = page.locator('#tasks-view');
    await expect(tasksView).toBeVisible();

    // Check that empty state is visible
    const emptyState = page.locator('#tasks-empty');
    await expect(emptyState).toBeVisible();

    // Verify empty state title
    const emptyTitle = emptyState.locator('.empty-title');
    await expect(emptyTitle).toContainText('No tasks yet');

    // Verify "Create Your First Task" button exists
    const createBtn = emptyState.locator('button');
    await expect(createBtn).toContainText('Create Your First Task');
  });

  test('clicking "Create Your First Task" opens task modal', async ({ page, extensionId }) => {
    // Navigate to the side panel
    await page.goto(`chrome-extension://${extensionId}/sidepanel/panel.html`);
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(1000);

    // Switch to Tasks view
    await page.locator('#view-tasks-btn').click();
    await page.waitForTimeout(500);

    // Click "Create Your First Task" button
    const createBtn = page.locator('#tasks-empty button');
    await createBtn.click();

    // Wait for modal to appear
    await page.waitForTimeout(500);

    // Check that modal container is visible
    const modalContainer = page.locator('#modal-container');
    await expect(modalContainer).toBeVisible();

    // Check for modal
    const modal = modalContainer.locator('.modal');
    await expect(modal).toBeVisible();

    // Verify modal title (it's in .modal-header, not .modal-content)
    const modalTitle = page.locator('#modal-title');
    await expect(modalTitle).toContainText('Create New Task');

    // Verify form fields exist
    await expect(page.locator('#new-task-summary')).toBeVisible();
    await expect(page.locator('#new-task-notes')).toBeVisible();
    await expect(page.locator('#new-task-priority')).toBeVisible();
    await expect(page.locator('#new-task-collection')).toBeVisible();
  });

  test('creating a task adds it to the list', async ({ page, extensionId }) => {
    // Navigate to the side panel
    await page.goto(`chrome-extension://${extensionId}/sidepanel/panel.html`);
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(1000);

    // Switch to Tasks view
    await page.locator('#view-tasks-btn').click();
    await page.waitForTimeout(500);

    // Open task modal
    await page.locator('#tasks-empty button').click();
    await page.waitForTimeout(500);

    // Wait for modal to be visible
    await page.locator('#modal-container .modal').waitFor({ state: 'visible' });

    // Fill in task details
    await page.locator('#new-task-summary').fill('Test Task from E2E');
    await page.locator('#new-task-notes').fill('This is a test task created by Playwright');
    await page.locator('#new-task-priority').selectOption('high');

    // Submit form
    const submitBtn = page.locator('#modal-container button[type="submit"]');
    await submitBtn.click();

    // Wait for task to be created
    await page.waitForTimeout(1000);

    // Verify empty state is gone
    const emptyState = page.locator('#tasks-empty');
    await expect(emptyState).not.toBeVisible();

    // Verify tasks content is visible
    const tasksContent = page.locator('#tasks-content');
    await expect(tasksContent).toBeVisible();

    // Verify task card appears with correct summary
    const taskCard = page.locator('.task-card').first();
    await expect(taskCard).toBeVisible();

    // Check task title/summary is visible
    await expect(taskCard).toContainText('Test Task from E2E');
  });

  test('tasks persist across page loads', async ({ page, extensionId }) => {
    // This test verifies that the task created in test 3 persists in IndexedDB
    // Note: This test gets a fresh page, but shares the same browser context

    // Navigate to the panel (fresh page load)
    await page.goto(`chrome-extension://${extensionId}/sidepanel/panel.html`);
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(1000);

    // Switch to Tasks view
    await page.locator('#view-tasks-btn').click();
    await page.waitForTimeout(500);

    // The task from test 3 should be visible (persistence test)
    const taskCards = page.locator('.task-card');
    const taskCount = await taskCards.count();

    // Should have at least 1 task from test 3
    expect(taskCount).toBeGreaterThanOrEqual(1);

    // Verify the first task is there
    await expect(taskCards.first()).toBeVisible();
    await expect(taskCards.first()).toContainText('Test Task from E2E');
  });

  test('Create Collection button is visible and clickable', async ({ page, extensionId }) => {
    // Navigate to the side panel
    await page.goto(`chrome-extension://${extensionId}/sidepanel/panel.html`);
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(1000);

    // Switch to Collections view
    await page.locator('#view-collections-btn').click();
    await page.waitForTimeout(500);

    // Verify Create Collection button exists and is visible
    const createCollectionBtn = page.locator('#save-window-btn');
    await expect(createCollectionBtn).toBeVisible();
    await expect(createCollectionBtn).toBeEnabled();
    await expect(createCollectionBtn).toContainText('Create Collection');

    // Click Create Collection button
    await createCollectionBtn.click();
    await page.waitForTimeout(500);

    // Verify modal opens
    const modalContainer = page.locator('#modal-container');
    await expect(modalContainer).toBeVisible();

    const modal = modalContainer.locator('.modal');
    await expect(modal).toBeVisible();

    // Verify modal has correct title
    const modalTitle = page.locator('#modal-title');
    await expect(modalTitle).toContainText('Create Collection');

    // Verify form fields
    await expect(page.locator('#collection-name')).toBeVisible();
    await expect(page.locator('#collection-description')).toBeVisible();
    await expect(page.locator('#icon-group [data-emoji-trigger]')).toBeVisible();
    await expect(page.locator('#collection-tags')).toBeVisible();
  });

  test('Create Collection captures tabs and folders from current window', async ({ page, context, extensionId }) => {
    // Three websites in the same window, two of them in a group
    const pages = [];
    for (const path of ['/one', '/two', '/three']) {
      const websitePage = await context.newPage();
      await websitePage.goto(website.base + path);
      pages.push(websitePage);
    }

    // Navigate to side panel
    await page.goto(`chrome-extension://${extensionId}/sidepanel/panel.html`);
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(1000);
    await page.evaluate(async urls => {
      const { id: windowId } = await chrome.windows.getCurrent();
      const tabs = (await chrome.tabs.query({ windowId })).filter(tab => urls.includes(tab.url));
      const groupId = await chrome.tabs.group({ tabIds: tabs.map(tab => tab.id), createProperties: { windowId } });
      await chrome.tabGroups.update(groupId, { title: 'Numbers' });
    }, [`${website.base}/one`, `${website.base}/two`]);

    // Switch to Collections view
    await page.locator('#view-collections-btn').click();
    await page.waitForTimeout(500);

    // Click Create Collection
    await page.locator('#save-window-btn').click();
    await page.waitForTimeout(500);

    // Fill in form
    await page.locator('#collection-name').fill('Test Collection from Window');
    await page.locator('#collection-description').fill('Captured from E2E test');

    // Submit form
    const submitBtn = page.locator('#modal-container button[type="submit"]');
    await submitBtn.click();
    await expect(page.locator('#modal-container .modal')).not.toBeVisible();

    // Verify what was stored
    const { folders, tabs } = await page.evaluate(async () => {
      const { getAllCollections, getCompleteCollection } = await import('../services/utils/storage-queries.js');
      const { id } = (await getAllCollections()).find(c => c.name === 'Test Collection from Window');
      const { folders, ungroupedTabs } = await getCompleteCollection(id);
      return {
        folders: folders.map(folder => ({ name: folder.name, urls: folder.tabs.map(tab => tab.url) })),
        tabs: ungroupedTabs.map(tab => tab.url)
      };
    });
    expect(folders).toEqual([{ name: 'Numbers', urls: [`${website.base}/one`, `${website.base}/two`] }]);
    expect(tabs).toContain(`${website.base}/three`);

    for (const websitePage of pages) await websitePage.close();
  });
});

/**
 * E2E Tests: Side Panel Search & Filters
 *
 * Tests the search and filter functionality in the TabTaskTick side panel
 */

import { test, expect } from './fixtures/extension.js';

/**
 * Helper to ensure we're on collections view
 */
async function ensureCollectionsView(page) {
  const collectionsBtn = page.locator('#view-collections-btn');
  const isSelected = await collectionsBtn.getAttribute('aria-selected');
  if (isSelected !== 'true') {
    await collectionsBtn.click();
    await page.waitForTimeout(300);
  }
}

/**
 * Helper to ensure we're on tasks view
 */
async function ensureTasksView(page) {
  const tasksBtn = page.locator('#view-tasks-btn');
  const isSelected = await tasksBtn.getAttribute('aria-selected');
  if (isSelected !== 'true') {
    await tasksBtn.click();
    await page.waitForTimeout(300);
  }
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** Replaces everything that is stored with 4 collections and 5 tasks. The page has to be one of the extension */
async function seedTestData(page) {
  const now = Date.now();
  const collection = (id, name, description, icon, tags, windowId, created, lastAccessed) => ({
    id, name, description, icon, tags, windowId,
    isActive: windowId !== null,
    createdAt: now - created,
    metadata: { createdAt: now - created, lastAccessed: now - lastAccessed }
  });
  const task = (summary, notes, status, priority, collectionId, tags, created, dueIn) => ({
    id: summary, summary, notes, status, priority, collectionId, tags,
    tabIds: [],
    comments: [],
    createdAt: now - created,
    dueDate: dueIn === null ? null : now + dueIn,
    ...(status === 'fixed' && { completedAt: now - DAY })
  });

  await page.evaluate(async ({ collections, tasks }) => {
    const { clearAllData } = await import('./services/utils/db.js');
    const { saveCollection, saveTask } = await import('./services/utils/storage-queries.js');
    await clearAllData();
    await chrome.storage.local.clear(); // Filters, sorting and the view that the panel was left on
    for (const collection of collections) await saveCollection(collection);
    for (const task of tasks) await saveTask(task);
  }, {
    collections: [
      collection('alpha', 'Project Alpha', 'Backend API development', '📁', ['work', 'backend', 'urgent'], 1, 7 * DAY, HOUR),
      collection('react', 'Learning React', 'React hooks and patterns', '📚', ['learning', 'frontend'], 2, 3 * DAY, HOUR / 2),
      collection('tax', 'Tax Prep 2024', 'Tax documents and forms', '📋', ['personal', 'finance'], null, 30 * DAY, 10 * DAY),
      collection('house', 'House Renovation', 'DIY and home improvement', '🏠', ['personal', 'home'], null, 60 * DAY, 20 * DAY)
    ],
    tasks: [
      task('Fix auth bug', 'Users logged out after 5 min', 'active', 'high', 'alpha', ['bug'], 2 * DAY, DAY),
      task('Write API docs', 'Document authentication endpoints', 'open', 'medium', 'alpha', ['docs'], DAY, 7 * DAY),
      task('Study hooks patterns', 'useEffect, useState, useCallback', 'active', 'low', 'react', ['learning'], 3 * DAY, null),
      task('Buy groceries', 'Milk, eggs, bread', 'open', 'critical', null, [], 0, 2 * HOUR),
      task('Complete project review', 'Review all code changes', 'fixed', 'high', null, ['review'], 5 * DAY, null)
    ]
  });
}

/** Shows the tasks as one list, without groups */
async function showTasksUngrouped(page) {
  await page.selectOption('#group-by-select', 'none');
  await page.waitForSelector('.task-section.unified-list');
}

test.describe('Side Panel Search & Filters', () => {
  test.beforeEach(async ({ page, extensionId }) => {
    await page.goto(`chrome-extension://${extensionId}/test-page.html`);
    await seedTestData(page);
    await page.goto(`chrome-extension://${extensionId}/sidepanel/panel.html`);
    await expect(page.locator('.collection-card')).toHaveCount(4);
  });

  test('shows all collections and tasks without a search or filters', async ({ page }) => {
    await expect(page.locator('.collection-card')).toHaveCount(4);
    await page.click('#view-tasks-btn');
    await expect(page.locator('.task-card')).toHaveCount(5);
  });

  test.describe('Global Search', () => {
    test('should filter collections by name', async ({ page }) => {
      await ensureCollectionsView(page);

      const searchInput = page.locator('#global-search');
      await searchInput.fill('Alpha');

      // Wait for debounce (300ms)
      await page.waitForTimeout(350);

      // Should show only Project Alpha
      const collectionCards = page.locator('.collection-card');
      await expect(collectionCards).toHaveCount(1);
      await expect(collectionCards.first()).toContainText('Project Alpha');
    });

    test('should filter collections by description', async ({ page }) => {
      await ensureCollectionsView(page);

      const searchInput = page.locator('#global-search');
      await searchInput.fill('React');

      await page.waitForTimeout(350);

      const collectionCards = page.locator('.collection-card');
      await expect(collectionCards).toHaveCount(1);
      await expect(collectionCards.first()).toContainText('Learning React');
    });

    test('should filter collections by tags', async ({ page }) => {
      await ensureCollectionsView(page);

      const searchInput = page.locator('#global-search');
      await searchInput.fill('personal');

      await page.waitForTimeout(350);

      // Should show Tax Prep and House Renovation
      const collectionCards = page.locator('.collection-card');
      await expect(collectionCards).toHaveCount(2);
    });

    test('should filter tasks by summary', async ({ page }) => {
      await ensureTasksView(page);

      const searchInput = page.locator('#global-search');
      await searchInput.fill('groceries');

      await page.waitForTimeout(350);

      // Should show only "Buy groceries"
      const taskCards = page.locator('.task-card');
      await expect(taskCards).toHaveCount(1);
      await expect(taskCards.first()).toContainText('Buy groceries');
    });

    test('should filter tasks by notes', async ({ page }) => {
      await ensureTasksView(page);

      const searchInput = page.locator('#global-search');
      await searchInput.fill('useeffect');

      await page.waitForTimeout(350);

      // Should show only "Study hooks patterns" which has "useEffect" in notes
      const taskCards = page.locator('.task-card');
      await expect(taskCards).toHaveCount(1);
      await expect(taskCards.first()).toContainText('Study hooks patterns');
    });

    test('should show no results message when search has no matches', async ({ page }) => {
      await ensureCollectionsView(page);

      const searchInput = page.locator('#global-search');

      // Clear any previous search first
      await searchInput.clear();
      await page.waitForTimeout(350);

      // Verify we start with all collections
      let collectionCards = page.locator('.collection-card');
      await expect(collectionCards).toHaveCount(4);

      // Now search for non-existent term
      await searchInput.fill('nonexistent-search-term-xyz');
      await page.waitForTimeout(500); // Longer wait for debounce + render

      // Should show no results
      collectionCards = page.locator('.collection-card');
      await expect(collectionCards).toHaveCount(0);
    });

    test('should clear search on input clear', async ({ page }) => {
      await ensureCollectionsView(page);

      const searchInput = page.locator('#global-search');

      // First make sure search is empty
      await searchInput.clear();
      await page.waitForTimeout(350);

      // Should show all 4 collections initially
      let collectionCards = page.locator('.collection-card');
      await expect(collectionCards).toHaveCount(4);

      // Now search for Alpha
      await searchInput.fill('Alpha');
      await page.waitForTimeout(350);

      // Verify filtered to 1
      collectionCards = page.locator('.collection-card');
      await expect(collectionCards).toHaveCount(1);

      // Clear search
      await searchInput.clear();
      await page.waitForTimeout(350);

      // Should show all 4 collections again
      collectionCards = page.locator('.collection-card');
      await expect(collectionCards).toHaveCount(4);
    });
  });

  test.describe('Collections Filters', () => {
    test('should toggle filters panel', async ({ page }) => {
      const toggleBtn = page.locator('#toggle-filters-btn');
      const filtersPanel = page.locator('#filters-panel');

      // Initially hidden
      await expect(filtersPanel).toHaveClass(/hidden/);

      // Click to show
      await toggleBtn.click();
      await page.waitForTimeout(100);
      await expect(filtersPanel).not.toHaveClass(/hidden/);
      await expect(toggleBtn).toHaveClass(/active/);

      // Click to hide
      await toggleBtn.click();
      await page.waitForTimeout(100);
      await expect(filtersPanel).toHaveClass(/hidden/);
      await expect(toggleBtn).not.toHaveClass(/active/);
    });

    test('should filter collections by state (Active)', async ({ page }) => {
      await ensureCollectionsView(page);

      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(100);

      // Wait for Active filter button to be visible
      const activeBtn = page.locator('[data-filter="state"][data-value="active"]');
      await activeBtn.waitFor({ state: 'visible' });

      // Click Active filter
      await activeBtn.click();
      await page.waitForTimeout(100);

      // Should show only active collections (2)
      const collectionCards = page.locator('.collection-card');
      await expect(collectionCards).toHaveCount(2);
      await expect(collectionCards.nth(0)).toContainText('Learning React'); // Most recent
      await expect(collectionCards.nth(1)).toContainText('Project Alpha');
    });

    test('should filter collections by state (Saved)', async ({ page }) => {
      await ensureCollectionsView(page);

      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(100);

      // Wait for Saved filter button to be visible
      const savedBtn = page.locator('[data-filter="state"][data-value="saved"]');
      await savedBtn.waitFor({ state: 'visible' });

      // Click Saved filter
      await savedBtn.click();
      await page.waitForTimeout(100);

      // Should show only saved collections (2)
      const collectionCards = page.locator('.collection-card');
      await expect(collectionCards).toHaveCount(2);
      await expect(collectionCards.nth(0)).toContainText('Tax Prep 2024'); // Most recent
      await expect(collectionCards.nth(1)).toContainText('House Renovation');
    });

    test('should filter collections by tags', async ({ page }) => {
      await ensureCollectionsView(page);

      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(100);

      // Select 'work' tag
      const workCheckbox = page.locator('[data-filter="tags"][value="work"]');
      await workCheckbox.check();
      await page.waitForTimeout(100);

      // Should show only Project Alpha
      const collectionCards = page.locator('.collection-card');
      await expect(collectionCards).toHaveCount(1);
      await expect(collectionCards.first()).toContainText('Project Alpha');
    });

    test('should filter collections by multiple tags (OR logic)', async ({ page }) => {
      await ensureCollectionsView(page);

      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(100);

      // Select 'work' and 'personal' tags
      await page.locator('[data-filter="tags"][value="work"]').check();
      await page.locator('[data-filter="tags"][value="personal"]').check();
      await page.waitForTimeout(100);

      // Should show collections with either tag (3 total)
      const collectionCards = page.locator('.collection-card');
      await expect(collectionCards).toHaveCount(3);
    });

    test('should sort collections by name', async ({ page }) => {
      await ensureCollectionsView(page);

      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(100);

      await page.selectOption('[data-filter="sortBy"]', 'name');

      // Open collections come first, both parts are sorted
      await expect(page.locator('.collection-card .collection-name')).toContainText([
        'Learning React', 'Project Alpha', 'House Renovation', 'Tax Prep 2024'
      ]);
    });

    test('should sort collections by created date', async ({ page }) => {
      await ensureCollectionsView(page);

      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(100);

      // Select created sort
      await page.selectOption('[data-filter="sortBy"]', 'created');
      await page.waitForTimeout(100);

      // Should be sorted by created date (newest first)
      const collectionCards = page.locator('.collection-card');
      await expect(collectionCards.nth(0)).toContainText('Learning React'); // 3 days ago
      await expect(collectionCards.nth(1)).toContainText('Project Alpha'); // 7 days ago
      await expect(collectionCards.nth(2)).toContainText('Tax Prep 2024'); // 30 days ago
      await expect(collectionCards.nth(3)).toContainText('House Renovation'); // 60 days ago
    });

    test('should clear collections filters', async ({ page }) => {
      await ensureCollectionsView(page);

      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(100);

      // Apply filters
      await page.click('[data-filter="state"][data-value="active"]');
      await page.locator('[data-filter="tags"][value="work"]').check();
      await page.waitForTimeout(100);

      // Should show 1 collection
      let collectionCards = page.locator('.collection-card');
      await expect(collectionCards).toHaveCount(1);

      // Clear filters
      await page.click('[data-clear-filters="collections"]');
      await page.waitForTimeout(100);

      // Should show all 4 collections
      collectionCards = page.locator('.collection-card');
      await expect(collectionCards).toHaveCount(4);

      // All filter button should be active
      await expect(page.locator('[data-filter="state"][data-value="all"]')).toHaveClass(/active/);
    });
  });

  test.describe('Tasks Filters', () => {
    test.beforeEach(async ({ page }) => {
      // Switch to tasks view
      await page.click('#view-tasks-btn');
      await page.waitForTimeout(100);
    });

    test('should filter tasks by status', async ({ page }) => {
      await ensureTasksView(page);

      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(100);

      // Select 'active' status
      await page.locator('[data-filter="status"][value="active"]').check();
      await page.waitForTimeout(100);

      // Should show 2 active tasks
      const taskCards = page.locator('.task-card');
      await expect(taskCards).toHaveCount(2);
      // Check that both expected tasks are present
      await expect(taskCards.filter({ hasText: 'Fix auth bug' })).toHaveCount(1);
      await expect(taskCards.filter({ hasText: 'Study hooks patterns' })).toHaveCount(1);
    });

    test('should filter tasks by multiple statuses', async ({ page }) => {
      await ensureTasksView(page);

      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(100);

      // Select 'open' and 'fixed' statuses
      await page.locator('[data-filter="status"][value="open"]').check();
      await page.locator('[data-filter="status"][value="fixed"]').check();
      await page.waitForTimeout(100);

      // Should show 3 tasks
      const taskCards = page.locator('.task-card');
      await expect(taskCards).toHaveCount(3);
    });

    test('should filter tasks by priority', async ({ page }) => {
      await ensureTasksView(page);

      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(100);

      // Select 'critical' priority
      await page.locator('[data-filter="priority"][value="critical"]').check();
      await page.waitForTimeout(100);

      // Should show only "Buy groceries"
      const taskCards = page.locator('.task-card');
      await expect(taskCards).toHaveCount(1);
      await expect(taskCards.first()).toContainText('Buy groceries');
    });

    test('should filter tasks by collection', async ({ page }) => {
      await ensureTasksView(page);

      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(300);

      // Scroll filters panel to ensure COLLECTION section is visible
      const filtersPanel = page.locator('#filters-panel');
      await filtersPanel.evaluate(el => el.scrollTo(0, el.scrollHeight));
      await page.waitForTimeout(200);

      // Find all collection filter checkboxes and locate Project Alpha by its label text
      // The checkbox structure: <label><input type="checkbox" data-filter="collection" value="{id}"> Project Alpha</label>
      const collectionCheckboxes = await page.locator('[data-filter="collection"]').all();

      let projectAlphaCheckbox = null;
      for (const checkbox of collectionCheckboxes) {
        const labelText = await checkbox.evaluate(el => el.parentElement?.textContent?.trim() || '');
        if (labelText.includes('Project Alpha')) {
          projectAlphaCheckbox = checkbox;
          break;
        }
      }

      if (!projectAlphaCheckbox) {
        throw new Error('Could not find Project Alpha collection filter checkbox');
      }

      await projectAlphaCheckbox.check();
      await page.waitForTimeout(300);

      // Should show 2 tasks from Project Alpha (Fix auth bug, Write API docs)
      const taskCards = page.locator('.task-card');
      await expect(taskCards).toHaveCount(2);
    });

    test('should filter uncategorized tasks', async ({ page }) => {
      await ensureTasksView(page);

      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(100);

      // Select Uncategorized
      await page.locator('[data-filter="collection"][value="uncategorized"]').check();
      await page.waitForTimeout(100);

      // Should show 2 uncategorized tasks: "Buy groceries" and "Complete project review"
      const taskCards = page.locator('.task-card');
      await expect(taskCards).toHaveCount(2);
      await expect(taskCards.filter({ hasText: 'Buy groceries' })).toHaveCount(1);
      await expect(taskCards.filter({ hasText: 'Complete project review' })).toHaveCount(1);
    });

    test('should sort tasks by due date', async ({ page }) => {
      await ensureTasksView(page);

      await showTasksUngrouped(page);
      await page.selectOption('#sort-by-select', 'dueDate');
      await page.click('#sort-direction-toggle'); // Soonest first

      const taskCards = page.locator('.task-card');
      await expect(taskCards.nth(0)).toContainText('Buy groceries'); // In 2 hours
      await expect(taskCards.nth(1)).toContainText('Fix auth bug'); // Tomorrow
      await expect(taskCards.nth(2)).toContainText('Write API docs'); // Next week
      await expect(taskCards).toHaveCount(5); // The last two have no due date
    });

    test('should sort tasks by priority', async ({ page }) => {
      await ensureTasksView(page);

      await showTasksUngrouped(page);
      await page.selectOption('#sort-by-select', 'priority');

      const taskCards = page.locator('.task-card');
      await expect(taskCards.nth(0)).toContainText('Buy groceries'); // Critical
      await expect(taskCards.nth(1)).toContainText(/Fix auth bug|Complete project review/); // High
      await expect(taskCards.nth(2)).toContainText(/Fix auth bug|Complete project review/);
      await expect(taskCards.nth(3)).toContainText('Write API docs'); // Medium
      await expect(taskCards.nth(4)).toContainText('Study hooks patterns'); // Low
    });

    test('should clear tasks filters', async ({ page }) => {
      await ensureTasksView(page);

      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(100);

      // Apply filters
      await page.locator('[data-filter="status"][value="active"]').check();
      await page.locator('[data-filter="priority"][value="high"]').check();
      await page.waitForTimeout(100);

      // Should show 1 task
      let taskCards = page.locator('.task-card');
      await expect(taskCards).toHaveCount(1);

      // Clear filters
      await page.click('[data-clear-filters="tasks"]');
      await page.waitForTimeout(100);

      // Should show all 5 tasks
      taskCards = page.locator('.task-card');
      await expect(taskCards).toHaveCount(5);
    });
  });

  test.describe('Filter Persistence', () => {
    test('should persist collections filters across panel reopens', async ({ page, extensionId }) => {
      await ensureCollectionsView(page);

      // Apply filters
      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(100);

      await page.click('[data-filter="state"][data-value="active"]');
      await page.locator('[data-filter="tags"][value="work"]').check();
      await page.selectOption('[data-filter="sortBy"]', 'name');
      await page.waitForTimeout(200);

      // Reload panel
      await page.goto(`chrome-extension://${extensionId}/sidepanel/panel.html`);
      await page.locator('.collection-card:visible, .task-card:visible').first().waitFor(); // Loaded

      // Open filters
      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(100);

      // Verify filters persisted
      await expect(page.locator('[data-filter="state"][data-value="active"]')).toHaveClass(/active/);
      await expect(page.locator('[data-filter="tags"][value="work"]')).toBeChecked();
      await expect(page.locator('[data-filter="sortBy"]')).toHaveValue('name');

      // Verify data is still filtered
      const collectionCards = page.locator('.collection-card');
      await expect(collectionCards).toHaveCount(1);
    });

    test('should persist tasks filters across panel reopens', async ({ page, extensionId }) => {
      await ensureTasksView(page);

      // Apply filters
      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(100);

      await page.locator('[data-filter="status"][value="active"]').check();
      await page.locator('[data-filter="priority"][value="high"]').check();
      await page.waitForTimeout(200);

      // NOTE: sortBy moved to presentation-controls.js (always-visible, not in filter panel)
      // It persists separately - tested in presentation controls tests

      // Reload panel
      await page.goto(`chrome-extension://${extensionId}/sidepanel/panel.html`);
      await page.locator('.collection-card:visible, .task-card:visible').first().waitFor(); // Loaded

      // Switch to tasks view
      await page.click('#view-tasks-btn');
      await page.waitForTimeout(100);

      // Open filters
      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(100);

      // Verify filters persisted
      await expect(page.locator('[data-filter="status"][value="active"]')).toBeChecked();
      await expect(page.locator('[data-filter="priority"][value="high"]')).toBeChecked();
      // sortBy persistence tested separately in presentation controls tests
    });

    test('should persist filter visibility state', async ({ page, extensionId }) => {
      await ensureCollectionsView(page);

      // Open filters
      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(100);

      // Note: Filter visibility is NOT persisted by design (always starts closed)
      // This test verifies that behavior

      // Reload panel
      await page.goto(`chrome-extension://${extensionId}/sidepanel/panel.html`);
      await page.locator('.collection-card:visible, .task-card:visible').first().waitFor(); // Loaded

      // Filters should be hidden
      const filtersPanel = page.locator('#filters-panel');
      await expect(filtersPanel).toHaveClass(/hidden/);
    });
  });

  test.describe('Combined Search and Filters', () => {
    test('should apply search and filters together on collections', async ({ page }) => {
      await ensureCollectionsView(page);

      // Apply search
      await page.fill('#global-search', 'Project');
      await page.waitForTimeout(350);

      // Apply filter
      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(100);
      await page.click('[data-filter="state"][data-value="active"]');
      await page.waitForTimeout(100);

      // Should show only "Project Alpha" (matches both search and filter)
      const collectionCards = page.locator('.collection-card');
      await expect(collectionCards).toHaveCount(1);
      await expect(collectionCards.first()).toContainText('Project Alpha');
    });

    test('should apply search and filters together on tasks', async ({ page }) => {
      await ensureTasksView(page);

      // Apply search
      await page.fill('#global-search', 'bug');
      await page.waitForTimeout(350);

      // Apply filters
      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(100);
      await page.locator('[data-filter="status"][value="active"]').check();
      await page.locator('[data-filter="priority"][value="high"]').check();
      await page.waitForTimeout(100);

      // Should show only "Fix auth bug"
      const taskCards = page.locator('.task-card');
      await expect(taskCards).toHaveCount(1);
      await expect(taskCards.first()).toContainText('Fix auth bug');
    });

    test('should show no results when search and filters exclude all items', async ({ page }) => {
      await ensureCollectionsView(page);

      // Apply search that has no matches in active collections
      await page.fill('#global-search', 'Tax');
      await page.waitForTimeout(350);

      await page.click('#toggle-filters-btn');
      await page.waitForTimeout(100);
      await page.click('[data-filter="state"][data-value="active"]');
      await page.waitForTimeout(100);

      // Should show no collections
      const collectionCards = page.locator('.collection-card');
      await expect(collectionCards).toHaveCount(0);
    });
  });
});

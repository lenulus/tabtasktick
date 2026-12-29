/**
 * Tasks View Component
 *
 * THIN component - all business logic via message passing to background
 * Renders task cards with:
 * - Grouping: UNCATEGORIZED → By Collection → COMPLETED
 * - Priority indicators (color-coded)
 * - Status badges
 * - Tab references with folder context
 * - Action buttons (Open Tabs, Mark Fixed, Edit, View Collection)
 * - Real-time updates from background messages
 */

import { notifications } from './components/notification.js';
import { modal } from './components/modal.js';
import { TabChipRenderer } from './components/tab-chip-renderer.js';
import { t, tPlural } from '../services/utils/i18n.js';
import { escapeHtml } from '../services/utils/html.js';
import { formatDueDate, isOverdue, toDateInputValue } from '../services/utils/dueDate.js';
import { getChangedFields } from '../services/utils/changedFields.js';

export class TasksView {
  constructor(controller) {
    this.controller = controller;
    this.contentContainer = null;
    this.collections = null; // Cache for collection lookups
    this.eventListenersAttached = false; // Track if event listeners are already attached
  }

  /**
   * Initialize the view
   */
  init() {
    this.contentContainer = document.getElementById('tasks-content');

    if (!this.contentContainer) {
      console.error('Tasks view container not found');
    }
  }

  /**
   * Render tasks with grouping and sorting options
   * @param {Array} tasks - Tasks to render (already sorted by panel.js controller)
   * @param {Array} collections - Collections for lookups
   * @param {Object} options - Presentation options from presentation-controls.js
   * @param {string} options.groupBy - 'collection'|'priority'|'status'|'none'
   * @param {string} options.sortBy - 'priority'|'dueDate'|'created'|'alpha' (for reference, sorting done by controller)
   * @param {string} options.sortDirection - 'asc'|'desc' (for reference, sorting done by controller)
   */
  render(tasks, collections, options = {}) {
    if (!tasks || tasks.length === 0) {
      this.renderEmpty();
      return;
    }

    // Cache collections for lookups
    this.collections = collections || [];

    // Default options (fallback to collection grouping for backwards compatibility)
    const groupBy = options.groupBy || 'collection';
    const sortBy = options.sortBy || 'priority';
    const sortDirection = options.sortDirection || 'desc';

    // Render based on grouping mode
    if (groupBy === 'none') {
      // Flat list - no grouping
      this.renderUnifiedList(tasks);
    } else {
      // Grouped rendering
      this.renderGroups(tasks, groupBy);
    }

    // Attach event listeners
    this.attachEventListeners();
  }

  /**
   * Render tasks as flat list (no grouping)
   * Used when groupBy='none'
   */
  renderUnifiedList(tasks) {
    const html = `
      <section class="task-section unified-list">
        <div class="tasks-list">
          ${tasks.map(task => this.renderTaskCard(task, false)).join('')}
        </div>
      </section>
    `;
    this.contentContainer.innerHTML = html;
  }

  /**
   * Render tasks with grouping
   * @param {Array} tasks - Tasks to render
   * @param {string} groupBy - 'collection'|'priority'|'status'
   */
  renderGroups(tasks, groupBy) {
    if (groupBy === 'collection') {
      this.renderGroupsByCollection(tasks);
    } else if (groupBy === 'priority') {
      this.renderGroupsByPriority(tasks);
    } else if (groupBy === 'status') {
      this.renderGroupsByStatus(tasks);
    }
  }

  /**
   * Render tasks grouped by collection (original behavior)
   */
  renderGroupsByCollection(tasks) {
    // Group tasks by collection
    const groups = this.groupTasks(tasks);

    // Render groups
    const html = [];

    // 1. Uncategorized (no collectionId) - shown first
    if (groups.uncategorized.length > 0) {
      html.push(this.renderTaskSection('uncategorized', t('sidepanel_tasks_uncategorized'), groups.uncategorized, true));
    }

    // 2. By Collection (sorted by last accessed)
    const sortedCollections = Object.entries(groups.byCollection)
      .sort((a, b) => {
        const collectionA = this.getCollection(a[0]);
        const collectionB = this.getCollection(b[0]);
        const timeA = collectionA?.metadata?.lastAccessed || collectionA?.metadata?.createdAt || 0;
        const timeB = collectionB?.metadata?.lastAccessed || collectionB?.metadata?.createdAt || 0;
        return timeB - timeA;
      });

    for (const [collectionId, collectionTasks] of sortedCollections) {
      const collection = this.getCollection(collectionId);
      if (collection) {
        const collectionName = collection.name || t('sidepanel_tasks_unnamedCollection');
        const isActive = collection.isActive;
        html.push(this.renderTaskSection(collectionId, collectionName, collectionTasks, false, isActive));
      }
    }

    // 3. Completed (collapsible section)
    if (groups.completed.length > 0) {
      html.push(this.renderCompletedSection(groups.completed));
    }

    this.contentContainer.innerHTML = html.join('');
  }

  /**
   * Render tasks grouped by priority
   */
  renderGroupsByPriority(tasks) {
    const groups = {
      critical: [],
      high: [],
      medium: [],
      low: [],
      none: []
    };

    for (const task of tasks) {
      const priority = task.priority || 'none';
      if (groups[priority]) {
        groups[priority].push(task);
      } else {
        groups.none.push(task);
      }
    }

    const html = [];
    const priorities = [
      { key: 'critical', label: t('sidepanel_tasks_groupCritical'), emoji: '🔴' },
      { key: 'high', label: t('sidepanel_tasks_groupHigh'), emoji: '🟠' },
      { key: 'medium', label: t('sidepanel_tasks_groupMedium'), emoji: '🟡' },
      { key: 'low', label: t('sidepanel_tasks_groupLow'), emoji: '🟢' },
      { key: 'none', label: t('sidepanel_tasks_groupNoPriority'), emoji: '⚪' }
    ];

    for (const { key, label, emoji } of priorities) {
      if (groups[key].length > 0) {
        html.push(this.renderTaskSection(key, `${emoji} ${label}`, groups[key], false));
      }
    }

    this.contentContainer.innerHTML = html.join('');
  }

  /**
   * Render tasks grouped by status
   */
  renderGroupsByStatus(tasks) {
    const groups = {
      open: [],
      active: [],
      fixed: [],
      abandoned: []
    };

    for (const task of tasks) {
      const status = task.status || 'open';
      if (groups[status]) {
        groups[status].push(task);
      }
    }

    const html = [];
    const statuses = [
      { key: 'open', label: t('sidepanel_tasks_statusOpen'), emoji: '📋' },
      { key: 'active', label: t('sidepanel_tasks_statusActive'), emoji: '🔵' },
      { key: 'fixed', label: t('sidepanel_tasks_statusFixed'), emoji: '✅' },
      { key: 'abandoned', label: t('sidepanel_tasks_statusAbandoned'), emoji: '❌' }
    ];

    for (const { key, label, emoji } of statuses) {
      if (groups[key].length > 0) {
        html.push(this.renderTaskSection(key, `${emoji} ${label}`, groups[key], false));
      }
    }

    this.contentContainer.innerHTML = html.join('');
  }

  /**
   * Group tasks by category
   */
  groupTasks(tasks) {
    const groups = {
      uncategorized: [],
      byCollection: {},
      completed: []
    };

    for (const task of tasks) {
      // Completed tasks (fixed or abandoned)
      if (task.status === 'fixed' || task.status === 'abandoned') {
        groups.completed.push(task);
        continue;
      }

      // Uncategorized (no collectionId)
      if (!task.collectionId) {
        groups.uncategorized.push(task);
        continue;
      }

      // By collection
      if (!groups.byCollection[task.collectionId]) {
        groups.byCollection[task.collectionId] = [];
      }
      groups.byCollection[task.collectionId].push(task);
    }

    return groups;
  }

  /**
   * Get collection by ID
   */
  getCollection(collectionId) {
    if (!this.collections) return null;
    return this.collections.find(c => c.id === collectionId);
  }

  /**
   * Render empty state
   */
  renderEmpty() {
    if (this.contentContainer) {
      this.contentContainer.innerHTML = '';
    }
  }

  /**
   * Render a task section
   */
  renderTaskSection(sectionId, sectionTitle, tasks, isUncategorized = false, isActive = false) {
    // Tasks are already sorted by panel.js controller according to user's sortBy filter
    // DO NOT re-sort here - respect the order from controller
    const activeIndicator = isActive ? '<span class="active-indicator">🟢</span>' : '';

    return `
      <section class="task-section" data-section-id="${escapeHtml(sectionId)}">
        <h2 class="section-header">
          <span class="section-title">${escapeHtml(sectionTitle)}${activeIndicator}</span>
          <span class="section-count">${tasks.length}</span>
        </h2>
        <div class="tasks-list">
          ${tasks.map(task => this.renderTaskCard(task, isUncategorized)).join('')}
        </div>
      </section>
    `;
  }

  /**
   * Render completed section (collapsible)
   */
  renderCompletedSection(tasks) {
    // Tasks are already sorted by panel.js controller according to user's sortBy filter
    // DO NOT re-sort here - respect the order from controller
    return `
      <section class="task-section task-section-collapsible collapsed" data-section-id="completed">
        <h2 class="section-header clickable" data-toggle-section="completed">
          <span class="section-title">
            <span class="collapse-icon">▶</span>
            ${t('sidepanel_tasks_completed')}
          </span>
          <span class="section-count">${tasks.length}</span>
        </h2>
        <div class="tasks-list">
          ${tasks.map(task => this.renderTaskCard(task, false, true)).join('')}
        </div>
      </section>
    `;
  }

  /**
   * Render a single task card
   */
  renderTaskCard(task, isUncategorized = false, isCompleted = false) {
    const priorityClass = this.getPriorityClass(task.priority);
    const priorityIcon = this.getPriorityIcon(task.priority);
    const statusBadge = this.getStatusBadge(task.status);
    const dueDateHtml = this.renderDueDate(task.dueDate);
    const collectionBadge = isUncategorized ? '' : this.renderCollectionBadge(task.collectionId);
    // Phase 11: Use new tabReferences field, fallback to old tabIds
    const tabRefs = task.tabReferences || [];
    const tabReferenceBadge = TabChipRenderer.renderTabReferenceBadge(tabRefs, task.id);

    const actionButtons = isCompleted
      ? `
          <button class="btn btn-link task-action" data-action="view-collection" data-collection-id="${escapeHtml(task.collectionId || '')}" ${!task.collectionId ? 'disabled' : ''}>${t('sidepanel_tasks_viewCollection')}</button>
          <button class="btn btn-danger task-action" data-action="delete" data-task-id="${escapeHtml(task.id)}">${t('sidepanel_tasks_delete')}</button>
        `
      : `
          <button class="btn btn-primary task-action" data-action="open-tabs" data-task-id="${escapeHtml(task.id)}">${t('sidepanel_tasks_openTabs')}</button>
          <button class="btn btn-secondary task-action" data-action="mark-fixed" data-task-id="${escapeHtml(task.id)}">${t('sidepanel_tasks_markFixed')}</button>
          <button class="btn btn-link task-action" data-action="edit" data-task-id="${escapeHtml(task.id)}">${t('sidepanel_tasks_edit')}</button>
          ${task.collectionId ? `<button class="btn btn-link task-action" data-action="view-collection" data-collection-id="${escapeHtml(task.collectionId)}">${t('sidepanel_tasks_viewCollection')}</button>` : ''}
          <button class="btn btn-danger task-action" data-action="delete" data-task-id="${escapeHtml(task.id)}">${t('sidepanel_tasks_delete')}</button>
        `;

    return `
      <div class="task-card ${priorityClass}" data-task-id="${escapeHtml(task.id)}">
        <div class="task-header">
          <div class="task-meta">
            ${priorityIcon}
            ${statusBadge}
            ${collectionBadge}
          </div>
          ${dueDateHtml}
        </div>
        <div class="task-body">
          <h3 class="task-summary">${escapeHtml(task.summary)}</h3>
          ${tabReferenceBadge}
        </div>
        <div class="task-actions">
          ${actionButtons}
        </div>
      </div>
    `;
  }

  /**
   * Get priority CSS class
   */
  getPriorityClass(priority) {
    const map = {
      critical: 'priority-critical',
      high: 'priority-high',
      medium: 'priority-medium',
      low: 'priority-low'
    };
    return map[priority] || map.medium;
  }

  /**
   * Get priority icon
   */
  getPriorityIcon(priority) {
    if (priority === 'critical' || priority === 'high') {
      return '<span class="priority-icon priority-high-icon">🔴</span>';
    }
    return '<span class="priority-icon priority-low-icon">⚪</span>';
  }

  /**
   * Get status badge HTML
   */
  getStatusBadge(status) {
    const statusLabels = {
      open: t('sidepanel_tasks_statusOpen'),
      active: t('sidepanel_tasks_statusActive'),
      fixed: t('sidepanel_tasks_statusFixed'),
      abandoned: t('sidepanel_tasks_statusAbandoned')
    };
    const label = statusLabels[status] || statusLabels.open;
    return `<span class="status-badge status-${escapeHtml(status)}">${escapeHtml(label)}</span>`;
  }

  /**
   * Render due date
   */
  renderDueDate(dueDate) {
    if (!dueDate) return '';

    const overdue = isOverdue(dueDate);
    const dueDateStr = formatDueDate(dueDate, {
      month: 'short',
      day: 'numeric',
      year: dueDate - Date.now() > 365 * 24 * 60 * 60 * 1000 ? 'numeric' : undefined
    });

    const dueText = overdue
      ? t('sidepanel_tasks_dueOverdue', dueDateStr)
      : t('sidepanel_tasks_due', dueDateStr);

    return `
      <div class="task-due-date ${overdue ? 'overdue' : ''}">
        ${escapeHtml(dueText)}
      </div>
    `;
  }

  /**
   * Render collection badge
   */
  renderCollectionBadge(collectionId) {
    if (!collectionId) return '';

    const collection = this.getCollection(collectionId);
    if (!collection) return '';

    const isActive = collection.isActive;
    const activeIndicator = isActive ? ' 🟢' : '';

    return `
      <span class="collection-badge" data-collection-id="${escapeHtml(collectionId)}">
        ${escapeHtml(collection.name || t('sidepanel_tasks_unnamed'))}${activeIndicator}
      </span>
    `;
  }

  /**
   * Attach event listeners
   */
  attachEventListeners() {
    // Only attach listeners once to prevent duplicate handlers
    if (this.eventListenersAttached) {
      return;
    }

    this.eventListenersAttached = true;

    // Task action buttons
    this.contentContainer?.addEventListener('click', async (e) => {
      const actionBtn = e.target.closest('.task-action');
      if (actionBtn) {
        e.preventDefault();
        e.stopPropagation();

        const action = actionBtn.dataset.action;
        const taskId = actionBtn.dataset.taskId;
        const collectionId = actionBtn.dataset.collectionId;

        switch (action) {
        case 'open-tabs':
          await this.handleOpenTabs(taskId);
          break;
        case 'mark-fixed':
          await this.handleMarkFixed(taskId);
          break;
        case 'edit':
          await this.handleEditTask(taskId);
          break;
        case 'view-collection':
          this.handleViewCollection(collectionId);
          break;
        case 'delete':
          await this.handleDeleteTask(taskId);
          break;
        }
        return; // Prevent further event processing
      }

      // Toggle completed section
      const toggleHeader = e.target.closest('[data-toggle-section]');
      if (toggleHeader) {
        const sectionId = toggleHeader.dataset.toggleSection;
        const section = this.contentContainer.querySelector(`[data-section-id="${sectionId}"]`);
        if (section) {
          section.classList.toggle('collapsed');
        }
      }
    });
  }

  /**
   * Handle opening task tabs
   * Phase 6 feature - placeholder for now
   */
  async handleOpenTabs(taskId) {
    try {
      notifications.show(t('sidepanel_tasks_openingTabs'), 'info');

      const response = await chrome.runtime.sendMessage({
        action: 'openTaskTabs',
        taskId
      });

      if (response.error) {
        throw new Error(response.error);
      }

      // Phase 11: response.tabsOpened (not response.opened)
      const tabsOpened = response.tabsOpened || 0;
      notifications.show(tPlural('sidepanel_tasks_openedTabs', tabsOpened), 'success');

      // Refresh data
      await this.controller.loadData();
    } catch (error) {
      console.error('Error opening task tabs:', error);
      notifications.show(
        error.message || t('sidepanel_tasks_openTabsFailed'),
        'error'
      );
    }
  }

  /**
   * Handle marking task as fixed
   */
  async handleMarkFixed(taskId) {
    try {
      const response = await chrome.runtime.sendMessage({
        action: 'updateTask',
        id: taskId,
        updates: {
          status: 'fixed'
        }
      });

      if (response.error) {
        throw new Error(response.error);
      }

      // Show success with undo notification
      notifications.show(t('sidepanel_tasks_markedFixed'), 'success');

      // Refresh data
      await this.controller.loadData();
    } catch (error) {
      console.error('Error marking task as fixed:', error);
      notifications.show(
        error.message || t('sidepanel_tasks_markFixedFailed'),
        'error'
      );
    }
  }

  /**
   * Handle editing task
   */
  async handleEditTask(taskId) {
    try {
      // Get task data
      const response = await chrome.runtime.sendMessage({
        action: 'getTask',
        id: taskId
      });

      if (response.error) {
        throw new Error(response.error);
      }

      const task = response.task;

      // Show edit modal
      this.showEditTaskModal(task);
    } catch (error) {
      console.error('Error loading task for edit:', error);
      notifications.show(
        error.message || t('sidepanel_tasks_loadFailed'),
        'error'
      );
    }
  }

  /**
   * Handle delete task
   */
  async handleDeleteTask(taskId) {
    try {
      // Get task data for confirmation
      const response = await chrome.runtime.sendMessage({
        action: 'getTask',
        id: taskId
      });

      if (response.error) {
        throw new Error(response.error);
      }

      const task = response.task;

      // Show confirmation modal
      const confirmed = await this.showDeleteConfirmation(task);
      if (!confirmed) return;

      // Delete the task via message
      const deleteResponse = await chrome.runtime.sendMessage({
        action: 'deleteTask',
        id: taskId
      });

      if (deleteResponse && deleteResponse.success) {
        notifications.success(t('sidepanel_tasks_deleted', task.summary));
        // Reload data
        await this.controller.loadData();
      } else {
        throw new Error(deleteResponse?.error || 'Delete failed');
      }
    } catch (error) {
      console.error('Failed to delete task:', error);
      notifications.error(t('sidepanel_tasks_deleteFailed'));
    }
  }

  /**
   * Show delete confirmation modal
   */
  async showDeleteConfirmation(task) {
    return new Promise((resolve) => {
      const collectionInfo = task.collectionId
        ? `<p>${t('sidepanel_tasks_deleteCollectionInfo')}</p>`
        : '';

      modal.open({
        title: t('sidepanel_tasks_deleteTitle'),
        content: `
          <p>${t('sidepanel_tasks_deleteQuestion')}</p>
          <p class="task-summary-preview"><strong>"${escapeHtml(task.summary)}"</strong></p>
          ${collectionInfo}
          <p class="danger-text">${t('sidepanel_collections_actionUndone')}</p>
        `,
        actions: [
          {
            label: t('common_cancel'),
            className: 'btn-secondary',
            onClick: () => {
              modal.close();
              resolve(false);
            }
          },
          {
            label: t('common_delete'),
            className: 'btn-danger',
            onClick: () => {
              modal.close();
              resolve(true);
            }
          }
        ]
      });
    });
  }

  /**
   * Show edit task modal
   */
  async showEditTaskModal(task) {
    // Build collection options
    const collectionOptions = this.collections
      ? this.collections.map(c => `
          <option value="${escapeHtml(c.id)}" ${task.collectionId === c.id ? 'selected' : ''}>
            ${escapeHtml(c.name)}
          </option>
        `).join('')
      : '';

    // Phase 11: Render existing tab references or empty state
    const tabReferencesHtml = await TabChipRenderer.renderTabReferences(task.tabReferences || []);

    const formHtml = `
      <form id="edit-task-form" class="modal-form">
        <div class="form-group">
          <label for="task-summary">${t('sidepanel_task_summaryLabel')}</label>
          <input
            type="text"
            id="task-summary"
            name="summary"
            class="form-control"
            value="${escapeHtml(task.summary)}"
            required
            maxlength="255"
          >
        </div>

        <!-- Phase 11: Tab Association Section -->
        <div class="tab-association-section" id="tab-association-section">
          <label class="section-label">${t('sidepanel_task_contextLabel')}</label>
          <div class="tab-chip-container" id="tab-chip-container">
            ${tabReferencesHtml}
          </div>
          <p class="helper-text">${t('sidepanel_task_contextHelper')}</p>
        </div>

        <div class="form-group">
          <label for="task-notes">${t('sidepanel_task_notesLabel')}</label>
          <textarea
            id="task-notes"
            name="notes"
            class="form-control"
            rows="4"
          >${escapeHtml(task.notes || '')}</textarea>
        </div>

        <div class="form-group">
          <label for="task-collection">${t('sidepanel_task_collectionLabel')}</label>
          <select id="task-collection" name="collectionId" class="form-control">
            <option value="" ${!task.collectionId ? 'selected' : ''}>${t('sidepanel_task_uncategorized')}</option>
            ${collectionOptions}
          </select>
        </div>

        <div class="form-row">
          <div class="form-group">
            <label for="task-priority">${t('sidepanel_task_priorityLabel')}</label>
            <select id="task-priority" name="priority" class="form-control">
              <option value="low" ${task.priority === 'low' ? 'selected' : ''}>${t('sidepanel_task_priorityLow')}</option>
              <option value="medium" ${task.priority === 'medium' ? 'selected' : ''}>${t('sidepanel_task_priorityMedium')}</option>
              <option value="high" ${task.priority === 'high' ? 'selected' : ''}>${t('sidepanel_task_priorityHigh')}</option>
              <option value="critical" ${task.priority === 'critical' ? 'selected' : ''}>${t('sidepanel_task_priorityCritical')}</option>
            </select>
          </div>

          <div class="form-group">
            <label for="task-status">${t('sidepanel_task_statusLabel')}</label>
            <select id="task-status" name="status" class="form-control">
              <option value="open" ${task.status === 'open' ? 'selected' : ''}>${t('sidepanel_task_statusOpen')}</option>
              <option value="active" ${task.status === 'active' ? 'selected' : ''}>${t('sidepanel_task_statusActive')}</option>
              <option value="fixed" ${task.status === 'fixed' ? 'selected' : ''}>${t('sidepanel_task_statusFixed')}</option>
              <option value="abandoned" ${task.status === 'abandoned' ? 'selected' : ''}>${t('sidepanel_task_statusAbandoned')}</option>
            </select>
          </div>
        </div>

        <div class="form-group">
          <label for="task-due-date">${t('sidepanel_task_dueDateLabel')}</label>
          <input
            type="date"
            id="task-due-date"
            name="dueDate"
            class="form-control"
            value="${escapeHtml(toDateInputValue(task.dueDate))}"
          >
        </div>

        <div class="form-group">
          <label for="task-tags">${t('sidepanel_task_tagsLabel')}</label>
          <input
            type="text"
            id="task-tags"
            name="tags"
            class="form-control"
            value="${escapeHtml((task.tags || []).join(', '))}"
          >
        </div>

        <div class="modal-actions">
          <button type="button" class="btn btn-secondary" data-modal-cancel>${t('common_cancel')}</button>
          <button type="submit" class="btn btn-primary">${t('sidepanel_task_saveChanges')}</button>
        </div>
      </form>
    `;

    modal.open({
      title: t('sidepanel_tasks_editTitle'),
      content: formHtml
    });

    // Before the user can change anything
    const form = document.getElementById('edit-task-form');
    const shown = { ...this.readTaskForm(form), tabReferences: task.tabReferences || [] };

    // Attach form handler and tab chip handlers after modal is created
    requestAnimationFrame(() => {
      const cancelBtn = form?.querySelector('[data-modal-cancel]');

      form?.addEventListener('submit', async (e) => {
        e.preventDefault();
        await this.saveTaskEdits(task.id, shown, this.readTaskForm(form));
      });

      cancelBtn?.addEventListener('click', () => {
        modal.close();
      });

      // Setup tab chip interaction handlers
      TabChipRenderer.setupTabChipHandlers(
        '#tab-chip-container',
        task.tabReferences || [],
        { multipleMode: true } // Multiple tabs allowed in edit modal
      );
    });
  }

  /**
   * Read the fields of the edit form
   */
  readTaskForm(form) {
    const formData = new FormData(form);
    const fields = {
      summary: formData.get('summary')?.trim(),
      notes: formData.get('notes')?.trim() || '',
      collectionId: formData.get('collectionId') || null,
      priority: formData.get('priority'),
      status: formData.get('status'),
      tags: formData.get('tags')
        ?.split(',')
        .map(t => t.trim())
        .filter(t => t.length > 0) || [],
      dueDate: formData.get('dueDate') || null,
      tabReferences: []
    };

    // Phase 11: Include updated tab references
    const container = document.getElementById('tab-chip-container');
    if (container?.dataset.tabReferences) {
      try {
        fields.tabReferences = JSON.parse(container.dataset.tabReferences);
      } catch (error) {
        console.warn('[Phase 11] Failed to parse tab references:', error);
      }
    }
    return fields;
  }

  /**
   * Save task edits
   * @param {string} taskId
   * @param {Object} shown - Fields when the form was shown
   * @param {Object} edited - Fields now
   */
  async saveTaskEdits(taskId, shown, edited) {
    try {
      if (!edited.summary) {
        notifications.show(t('sidepanel_task_summaryRequired'), 'error');
        return;
      }

      const response = await chrome.runtime.sendMessage({
        action: 'updateTask',
        id: taskId,
        updates: getChangedFields(shown, edited)
      });

      if (response.error) {
        throw new Error(response.error);
      }

      modal.close();
      notifications.show(t('sidepanel_tasks_updated'), 'success');

      // Refresh data
      await this.controller.loadData();
    } catch (error) {
      console.error('Error saving task edits:', error);
      notifications.show(
        error.message || t('sidepanel_tasks_saveEditsFailed'),
        'error'
      );
    }
  }

  /**
   * Handle viewing collection
   */
  async handleViewCollection(collectionId) {
    if (!collectionId) return;

    await this.controller.switchView('collections');
    await this.controller.collectionDetailView?.show(collectionId);
  }
}

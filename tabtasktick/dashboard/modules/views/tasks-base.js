// Tasks Base Module
// Shared infrastructure for Kanban and List views

import state from '../core/state.js';

import {
  showNotification
} from '../core/shared-utils.js';

import modalService from '../core/modal-service.js';
import keyboardShortcuts from '../keyboard-shortcuts.js';
import { getSharedFiltersInstance } from './tasks-filters-shared.js';

import { t, tPlural } from '../../../services/utils/i18n.js';
import { escapeHtml } from '../../../services/utils/html.js';
import { formatDueDate, isOverdue, toDateInputValue } from '../../../services/utils/dueDate.js';

// Import view modules statically (no dynamic imports in Chrome extensions)
import { loadKanbanView } from './tasks-kanban.js';
import { loadListView } from './tasks-list.js';

// ============================================================================
// Data Loading
// ============================================================================

/**
 * Loads all tasks and collections into the state
 * @returns {Promise<{tasks: Array, collections: Array}>} The tasks that match the filters, and all collections
 */
export async function loadTasksData() {
  try {
    const [tasksResponse, collectionsResponse] = await Promise.all([
      chrome.runtime.sendMessage({ action: 'getTasks' }),
      chrome.runtime.sendMessage({ action: 'getCollections' })
    ]);

    const tasks = tasksResponse?.tasks || [];
    const collections = collectionsResponse?.collections || [];

    state.set('tasks', tasks);
    state.set('collections', collections);

    const filters = getSharedFiltersInstance();
    if (!filters.initialized) {
      await filters.init();
      filters.onFiltersChange = reloadTasksView;
    }
    filters.populateCollections(collections); // Collections may have changed
    clearSelectedTasks(); // The tasks are about to be shown anew, with none selected

    return { tasks: filterTasks(tasks, filters.getFilters()), collections };
  } catch (error) {
    console.error('Error loading tasks data:', error);
    throw error;
  }
}

/** Loads the tasks again and shows them as before: as a board or a list, with the same filters and order */
export function reloadTasksView() {
  return state.get('tasksViewPreference') === 'list' ? loadListView() : loadKanbanView();
}

// ============================================================================
// Task Filtering
// ============================================================================

function filterTasks(tasks, filters) {
  return tasks.filter(task => {
    // Search filter
    if (filters.search) {
      const searchable = [
        task.summary,
        task.notes,
        ...(task.tags || [])
      ].join(' ').toLowerCase();

      if (!searchable.includes(filters.search.toLowerCase())) {
        return false;
      }
    }

    // Status filter
    if (filters.status && filters.status.length > 0) {
      if (!filters.status.includes(task.status)) {
        return false;
      }
    }

    // Priority filter
    if (filters.priority && filters.priority.length > 0) {
      if (!filters.priority.includes(task.priority)) {
        return false;
      }
    }

    // Collection filter (supports both array and single value)
    if (filters.collection) {
      const collections = Array.isArray(filters.collection) ? filters.collection : [filters.collection];

      if (collections.length > 0) {
        let matched = false;

        for (const collection of collections) {
          if (collection === 'uncategorized' || collection === '') {
            // Match uncategorized tasks
            if (!task.collectionId) {
              matched = true;
              break;
            }
          } else {
            // Match specific collection
            if (task.collectionId === collection) {
              matched = true;
              break;
            }
          }
        }

        if (!matched) return false;
      }
    }

    return true;
  });
}

// ============================================================================
// Task Sorting
// ============================================================================

export function sortTasks(tasks, sortBy, sortDirection = 'asc') {
  const sorted = [...tasks];

  sorted.sort((a, b) => {
    let comparison = 0;

    switch (sortBy) {
    case 'priority':
      const priorityOrder = { critical: 0, high: 1, medium: 2, low: 3 };
      comparison = (priorityOrder[a.priority] || 2) - (priorityOrder[b.priority] || 2);
      break;

    case 'dueDate':
      const aDate = a.dueDate ? new Date(a.dueDate).getTime() : Infinity;
      const bDate = b.dueDate ? new Date(b.dueDate).getTime() : Infinity;
      comparison = aDate - bDate;
      break;

    case 'created':
      comparison = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      break;

    case 'alpha':
      comparison = a.summary.localeCompare(b.summary);
      break;

    default:
      comparison = 0;
    }

    return sortDirection === 'desc' ? -comparison : comparison;
  });

  return sorted;
}

// ============================================================================
// Task Detail Modal
// ============================================================================

export function showTaskDetailModal(task, collections) {
  // Create modal using ModalService if it doesn't exist
  if (!modalService.exists('taskDetailModal')) {
    const bodyHtml = `
        <input type="hidden" id="taskDetailId">

        <div class="form-group">
          <label for="taskDetailSummary">${t('dashboard_tasks_fieldSummary')}</label>
          <input type="text" id="taskDetailSummary" class="form-control" placeholder="${t('dashboard_tasks_summaryPlaceholder')}">
        </div>

        <div class="form-group">
          <label for="taskDetailNotes">${t('dashboard_tasks_fieldNotes')}</label>
          <textarea id="taskDetailNotes" class="form-control" rows="4" placeholder="${t('dashboard_tasks_notesPlaceholder')}"></textarea>
        </div>

        <div class="form-row">
          <div class="form-group">
            <label for="taskDetailStatus">${t('dashboard_tasks_fieldStatus')}</label>
            <select id="taskDetailStatus" class="form-control">
              <option value="open">${t('dashboard_tasks_statusOpen')}</option>
              <option value="active">${t('dashboard_tasks_statusActive')}</option>
              <option value="fixed">${t('dashboard_tasks_statusFixed')}</option>
              <option value="abandoned">${t('dashboard_tasks_statusAbandoned')}</option>
            </select>
          </div>

          <div class="form-group">
            <label for="taskDetailPriority">${t('dashboard_tasks_fieldPriority')}</label>
            <select id="taskDetailPriority" class="form-control">
              <option value="low">${t('dashboard_tasks_priorityLow')}</option>
              <option value="medium">${t('dashboard_tasks_priorityMedium')}</option>
              <option value="high">${t('dashboard_tasks_priorityHigh')}</option>
              <option value="critical">${t('dashboard_tasks_priorityCritical')}</option>
            </select>
          </div>

          <div class="form-group">
            <label for="taskDetailDueDate">${t('dashboard_tasks_fieldDueDate')}</label>
            <input type="date" id="taskDetailDueDate" class="form-control">
          </div>
        </div>

        <div class="form-group">
          <label for="taskDetailCollection">${t('dashboard_tasks_fieldCollection')}</label>
          <select id="taskDetailCollection" class="form-control">
            <option value="">${t('dashboard_tasks_uncategorized')}</option>
          </select>
        </div>

        <div class="form-group">
          <label for="taskDetailTags">${t('dashboard_tasks_fieldTags')}</label>
          <input type="text" id="taskDetailTags" class="form-control" placeholder="${t('dashboard_tasks_tagsPlaceholder')}">
        </div>
    `;

    const footerHtml = `
      <button class="btn btn-danger" id="deleteTaskBtn">${t('common_delete')}</button>
      <button class="btn btn-secondary" id="cancelTaskDetailBtn">${t('common_cancel')}</button>
      <button class="btn btn-primary" id="saveTaskDetailBtn">${t('common_save')}</button>
    `;

    modalService.create({
      id: 'taskDetailModal',
      title: t('dashboard_tasks_detailTitle'),
      size: 'lg',
      body: bodyHtml,
      footer: footerHtml,
      events: {
        '#cancelTaskDetailBtn': hideTaskDetailModal,
        '#saveTaskDetailBtn': handleSaveTaskDetail,
        '#deleteTaskBtn': handleDeleteTask
      }
    });
  }

  // Populate modal with task data
  document.getElementById('taskDetailId').value = task.id;
  document.getElementById('taskDetailSummary').value = task.summary || '';
  document.getElementById('taskDetailNotes').value = task.notes || '';
  document.getElementById('taskDetailStatus').value = task.status || 'open';
  document.getElementById('taskDetailPriority').value = task.priority || 'medium';
  document.getElementById('taskDetailDueDate').value = toDateInputValue(task.dueDate);
  document.getElementById('taskDetailTags').value = (task.tags || []).join(', ');

  // Populate collection dropdown
  const collectionSelect = document.getElementById('taskDetailCollection');
  collectionSelect.innerHTML = `<option value="">${t('dashboard_tasks_uncategorized')}</option>`;
  collections.forEach(collection => {
    const option = document.createElement('option');
    option.value = collection.id;
    option.textContent = collection.name;
    if (collection.id === task.collectionId) {
      option.selected = true;
    }
    collectionSelect.appendChild(option);
  });

  // Show modal
  modalService.show('taskDetailModal');
}

export function hideTaskDetailModal() {
  modalService.hide('taskDetailModal');
}

async function handleSaveTaskDetail() {
  const taskId = document.getElementById('taskDetailId').value;
  const summary = document.getElementById('taskDetailSummary').value.trim();

  if (!summary) {
    showNotification(t('dashboard_tasks_summaryRequired'), 'error');
    return;
  }

  const tags = document.getElementById('taskDetailTags').value
    .split(',')
    .map(tag => tag.trim())
    .filter(tag => tag.length > 0);

  const taskData = {
    summary,
    notes: document.getElementById('taskDetailNotes').value.trim(),
    status: document.getElementById('taskDetailStatus').value,
    priority: document.getElementById('taskDetailPriority').value,
    dueDate: document.getElementById('taskDetailDueDate').value || null,
    collectionId: document.getElementById('taskDetailCollection').value || null,
    tags
  };

  // Check if this is a new task or an update
  const tasks = state.get('tasks') || [];
  const existingTask = tasks.find(task => task.id === taskId);
  const isNewTask = !existingTask;

  try {
    let result;

    if (isNewTask) {
      // Create new task
      result = await chrome.runtime.sendMessage({
        action: 'createTask',
        params: {
          id: taskId,
          ...taskData,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        }
      });

      if (result.success) {
        showNotification(t('dashboard_tasks_created'), 'success');
      }
    } else {
      // Update existing task
      result = await chrome.runtime.sendMessage({
        action: 'updateTask',
        id: taskId,
        updates: taskData
      });

      if (result.success) {
        showNotification(t('dashboard_tasks_updated'), 'success');
      }
    }

    if (result.success) {
      hideTaskDetailModal();

      reloadTasksView();
    } else {
      showNotification(t(isNewTask ? 'dashboard_tasks_createFailed' : 'dashboard_tasks_updateFailed'), 'error');
    }
  } catch (error) {
    console.error(`Error ${isNewTask ? 'creating' : 'updating'} task:`, error);
    showNotification(t(isNewTask ? 'dashboard_tasks_createFailed' : 'dashboard_tasks_updateFailed'), 'error');
  }
}

async function handleDeleteTask() {
  const taskId = document.getElementById('taskDetailId').value;
  const summary = document.getElementById('taskDetailSummary').value;

  if (!confirm(t('dashboard_tasks_deleteConfirm', summary))) {
    return;
  }

  try {
    const result = await chrome.runtime.sendMessage({
      action: 'deleteTask',
      id: taskId
    });

    if (result.success) {
      showNotification(t('dashboard_tasks_deleted'), 'success');
      hideTaskDetailModal();

      reloadTasksView();
    } else {
      showNotification(t('dashboard_tasks_deleteFailed'), 'error');
    }
  } catch (error) {
    console.error('Error deleting task:', error);
    showNotification(t('dashboard_tasks_deleteFailed'), 'error');
  }
}

// ============================================================================
// Bulk Actions
// ============================================================================

/** IDs of the tasks that are selected in the list */
const selectedTasks = new Set();

/** Attaches the listeners for selecting tasks and for the bar with the bulk actions. Called once */
export function setupBulkActions(container) {
  const selectAll = checked => {
    container.querySelector('#selectAllTasks').checked = checked;
    container.querySelectorAll('.task-checkbox').forEach(checkbox => {
      checkbox.checked = checked;
      checkbox.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };

  container.addEventListener('change', (e) => {
    if (e.target.id === 'selectAllTasks') {
      selectAll(e.target.checked);
    } else if (e.target.classList.contains('task-checkbox')) {
      const taskId = e.target.dataset.taskId;

      if (e.target.checked) {
        selectedTasks.add(taskId);
      } else {
        selectedTasks.delete(taskId);
      }

      updateBulkBar();
    }
  });

  document.getElementById('tasksSelectAll')?.addEventListener('click', () => selectAll(true));
  document.getElementById('tasksClearSelection')?.addEventListener('click', () => selectAll(false));
  document.querySelectorAll('#tasksBulkBar .bulk-action-btn').forEach(btn => {
    btn.addEventListener('click', () => handleBulkAction(btn.dataset.action));
  });
}

function clearSelectedTasks() {
  selectedTasks.clear();
  updateBulkBar();
}

function updateBulkBar() {
  const bulkBar = document.getElementById('tasksBulkBar');
  if (!bulkBar) return;

  const count = selectedTasks.size;
  const countSpan = bulkBar.querySelector('.bulk-count');

  if (count > 0) {
    bulkBar.style.display = 'flex';
    if (countSpan) {
      countSpan.textContent = tPlural('dashboard_tasks_selectedCount', count);
    }
  } else {
    bulkBar.style.display = 'none';
  }
}

async function handleBulkAction(action) {
  const taskIds = Array.from(selectedTasks);
  if (taskIds.length === 0) {
    showNotification(t('dashboard_tasks_noneSelected'), 'warning');
    return;
  }

  try {
    switch (action) {
    case 'changeStatus': {
      const status = prompt(t('dashboard_tasks_promptStatus'));
      if (!status) return;

      await bulkUpdateTasks(taskIds, { status });
      break;
    }

    case 'changePriority': {
      const priority = prompt(t('dashboard_tasks_promptPriority'));
      if (!priority) return;

      await bulkUpdateTasks(taskIds, { priority });
      break;
    }

    case 'delete': {
      if (!confirm(tPlural('dashboard_tasks_bulkDeleteConfirm', taskIds.length))) return;

      await bulkDeleteTasks(taskIds);
      break;
    }

    default:
      showNotification(t('dashboard_tasks_unknownAction', action), 'error');
    }
  } catch (error) {
    console.error('Error in bulk action:', error);
    showNotification(t('dashboard_tasks_actionFailed'), 'error');
  }
}

async function bulkUpdateTasks(taskIds, updates) {
  const done = await sendForEachTask(taskIds, id => ({ action: 'updateTask', id, updates }));
  showNotification(t('dashboard_tasks_bulkUpdated', [String(done), String(taskIds.length)]), done === taskIds.length ? 'success' : 'error');
  reloadTasksView();
}

async function bulkDeleteTasks(taskIds) {
  const done = await sendForEachTask(taskIds, id => ({ action: 'deleteTask', id }));
  showNotification(t('dashboard_tasks_bulkDeleted', [String(done), String(taskIds.length)]), done === taskIds.length ? 'success' : 'error');
  reloadTasksView();
}

/** Sends a message for each task and returns how many succeeded */
async function sendForEachTask(taskIds, createMessage) {
  let done = 0;

  for (const taskId of taskIds) {
    const message = createMessage(taskId);
    const result = await chrome.runtime.sendMessage(message);
    if (result?.success) {
      done++;
    } else {
      console.error(`${message.action} failed for task ${taskId}:`, result?.error);
    }
  }

  return done;
}

// ============================================================================
// Shared UI Helpers
// ============================================================================

export function renderPriorityBadge(priority) {
  const priorityColors = {
    critical: '#f5576c',
    high: '#fa709a',
    medium: '#667eea',
    low: '#4facfe'
  };

  const color = priorityColors[priority] || priorityColors.medium;
  const emoji = priority === 'critical' || priority === 'high' ? '🔴' : '⚪';

  const priorityLabels = {
    critical: t('dashboard_tasks_priorityCritical'),
    high: t('dashboard_tasks_priorityHigh'),
    medium: t('dashboard_tasks_priorityMedium'),
    low: t('dashboard_tasks_priorityLow')
  };
  const label = priorityLabels[priority] || priorityLabels.medium;

  return `<span class="priority-badge" style="background-color: ${color}; color: white;">
    ${emoji} ${label}
  </span>`;
}

export function renderStatusBadge(status) {
  const statusColors = {
    open: '#667eea',
    active: '#4facfe',
    fixed: '#43e97b',
    abandoned: '#999'
  };

  const color = statusColors[status] || statusColors.open;

  const statusLabels = {
    open: t('dashboard_tasks_statusOpen'),
    active: t('dashboard_tasks_statusActive'),
    fixed: t('dashboard_tasks_statusFixed'),
    abandoned: t('dashboard_tasks_statusAbandoned')
  };
  const label = statusLabels[status] || statusLabels.open;

  return `<span class="status-badge" style="background-color: ${color}; color: white;">
    ${label}
  </span>`;
}

export function renderDueDate(dueDate) {
  if (!dueDate) return '';

  const overdue = isOverdue(dueDate);

  return `<span class="due-date ${overdue ? 'overdue' : ''}">
    ${overdue ? '⚠️ ' : ''}${escapeHtml(formatDueDate(dueDate))}
  </span>`;
}

export function renderEmptyState(type, message = '') {
  let html = '';

  if (type === 'empty') {
    html = `
      <div class="empty-state">
        <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1">
          <path d="M9 11l3 3L22 4"></path>
          <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path>
        </svg>
        <h3>${t('dashboard_tasks_emptyTitle')}</h3>
        <p>${t('dashboard_tasks_emptyDescription')}</p>
        <button class="btn btn-primary" id="createFirstTask">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <line x1="12" y1="5" x2="12" y2="19"></line>
            <line x1="5" y1="12" x2="19" y2="12"></line>
          </svg>
          ${t('dashboard_tasks_emptyAction')}
        </button>
      </div>
    `;
  } else if (type === 'error') {
    html = `
      <div class="empty-state error">
        <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1">
          <circle cx="12" cy="12" r="10"></circle>
          <line x1="12" y1="8" x2="12" y2="12"></line>
          <line x1="12" y1="16" x2="12.01" y2="16"></line>
        </svg>
        <h3>${t('dashboard_tasks_errorTitle')}</h3>
        <p>${escapeHtml(message || t('dashboard_tasks_errorDescription'))}</p>
        <button class="btn btn-primary" id="retryLoadTasks">${t('dashboard_tasks_retry')}</button>
      </div>
    `;

    // Add event listener after setting innerHTML (CSP-compliant)
    setTimeout(() => {
      const retryBtn = document.getElementById('retryLoadTasks');
      if (retryBtn) {
        retryBtn.addEventListener('click', () => window.location.reload());
      }
    }, 0);
  } else if (type === 'no-results') {
    html = `
      <div class="empty-state">
        <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1">
          <circle cx="11" cy="11" r="8"></circle>
          <path d="m21 21-4.35-4.35"></path>
        </svg>
        <h3>${t('dashboard_tasks_noResultsTitle')}</h3>
        <p>${t('dashboard_tasks_noResultsDescription')}</p>
      </div>
    `;
  }

  return html;
}

// ============================================================================
// Keyboard Shortcuts (Phase 10)
// ============================================================================

export function setupTasksKeyboardShortcuts(keyboardShortcuts) {
  // Create New Task (n or c)
  keyboardShortcuts.register('n', async () => {
    const collections = state.get('collections') || [];
    const newTask = {
      id: crypto.randomUUID(),
      summary: '',
      notes: '',
      status: 'open',
      priority: 'medium',
      dueDate: null,
      collectionId: null,
      tags: [],
      tabIds: []
    };
    showTaskDetailModal(newTask, collections);
    keyboardShortcuts.showShortcutToast(t('dashboard_tasks_toastCreate'));
  }, {
    category: 'tasks',
    description: 'Create new task',
    context: 'tasks'
  });

  keyboardShortcuts.register('c', async () => {
    const collections = state.get('collections') || [];
    const newTask = {
      id: crypto.randomUUID(),
      summary: '',
      notes: '',
      status: 'open',
      priority: 'medium',
      dueDate: null,
      collectionId: null,
      tags: [],
      tabIds: []
    };
    showTaskDetailModal(newTask, collections);
  }, {
    category: 'tasks',
    description: 'Create new task',
    context: 'tasks'
  });

  // Edit Selected Task (e)
  keyboardShortcuts.register('e', () => {
    const focusedItem = keyboardShortcuts.getFocusedItem();
    if (focusedItem) {
      const taskId = focusedItem.dataset.taskId;
      if (taskId) {
        const tasks = state.get('tasks') || [];
        const collections = state.get('collections') || [];
        const task = tasks.find(t => t.id === taskId);
        if (task) {
          showTaskDetailModal(task, collections);
        }
      }
    }
  }, {
    category: 'tasks',
    description: 'Edit selected task',
    context: 'tasks'
  });

  // Delete Selected Task (d)
  keyboardShortcuts.register('d', async () => {
    const focusedItem = keyboardShortcuts.getFocusedItem();
    if (focusedItem) {
      const taskId = focusedItem.dataset.taskId;
      if (taskId) {
        if (confirm(t('dashboard_tasks_deleteConfirmGeneric'))) {
          try {
            await chrome.runtime.sendMessage({
              action: 'deleteTask',
              taskId
            });
            showNotification(t('dashboard_tasks_deleted'), 'success');
            reloadTasksView();
          } catch (error) {
            console.error('Failed to delete task:', error);
            showNotification(t('dashboard_tasks_deleteFailed'), 'error');
          }
        }
      }
    }
  }, {
    category: 'tasks',
    description: 'Delete selected task',
    context: 'tasks'
  });

  // Set Priority (1-4)
  const priorities = ['low', 'medium', 'high', 'critical'];
  priorities.forEach((priority, index) => {
    keyboardShortcuts.register((index + 1).toString(), async () => {
      const focusedItem = keyboardShortcuts.getFocusedItem();
      if (focusedItem) {
        const taskId = focusedItem.dataset.taskId;
        if (taskId) {
          try {
            await chrome.runtime.sendMessage({
              action: 'updateTask',
              id: taskId,
              updates: { priority }
            });
            const priorityLabels = {
              low: t('dashboard_tasks_priorityLow'),
              medium: t('dashboard_tasks_priorityMedium'),
              high: t('dashboard_tasks_priorityHigh'),
              critical: t('dashboard_tasks_priorityCritical')
            };
            showNotification(t('dashboard_tasks_prioritySet', priorityLabels[priority] || priority), 'success');
            reloadTasksView();
          } catch (error) {
            console.error('Failed to update priority:', error);
            showNotification(t('dashboard_tasks_updatePriorityFailed'), 'error');
          }
        }
      }
    }, {
      category: 'tasks',
      description: `Set priority to ${priority}`,
      context: 'tasks'
    });
  });

  // Cycle Status (s)
  keyboardShortcuts.register('s', async () => {
    const focusedItem = keyboardShortcuts.getFocusedItem();
    if (focusedItem) {
      const taskId = focusedItem.dataset.taskId;
      if (taskId) {
        const tasks = state.get('tasks') || [];
        const task = tasks.find(tk => tk.id === taskId);
        if (task) {
          const statusCycle = ['open', 'active', 'fixed'];
          const currentIndex = statusCycle.indexOf(task.status);
          const nextStatus = statusCycle[(currentIndex + 1) % statusCycle.length];

          try {
            await chrome.runtime.sendMessage({
              action: 'updateTask',
              id: taskId,
              updates: { status: nextStatus }
            });
            const statusLabels = {
              open: t('dashboard_tasks_statusOpen'),
              active: t('dashboard_tasks_statusActive'),
              fixed: t('dashboard_tasks_statusFixed'),
              abandoned: t('dashboard_tasks_statusAbandoned')
            };
            showNotification(t('dashboard_tasks_statusChanged', statusLabels[nextStatus] || nextStatus), 'success');
            reloadTasksView();
          } catch (error) {
            console.error('Failed to update status:', error);
            showNotification(t('dashboard_tasks_statusUpdateFailed'), 'error');
          }
        }
      }
    }
  }, {
    category: 'tasks',
    description: 'Cycle status (open → active → fixed)',
    context: 'tasks'
  });

  // Enter - Open detail modal
  keyboardShortcuts.register('enter', () => {
    const focusedItem = keyboardShortcuts.getFocusedItem();
    if (focusedItem) {
      const taskId = focusedItem.dataset.taskId;
      if (taskId) {
        const tasks = state.get('tasks') || [];
        const collections = state.get('collections') || [];
        const task = tasks.find(t => t.id === taskId);
        if (task) {
          showTaskDetailModal(task, collections);
        }
      }
    }
  }, {
    category: 'tasks',
    description: 'Open task detail',
    context: 'tasks'
  });

  // Open tabs for selected task (t)
  keyboardShortcuts.register('t', async () => {
    const focusedItem = keyboardShortcuts.getFocusedItem();
    if (focusedItem) {
      const taskId = focusedItem.dataset.taskId;
      if (taskId) {
        const tasks = state.get('tasks') || [];
        const task = tasks.find(tk => tk.id === taskId);
        if (task && task.tabIds && task.tabIds.length > 0) {
          try {
            // Focus the tabs associated with this task
            // THIN - delegate to TabActionsService via message passing
            for (const tabId of task.tabIds) {
              try {
                const result = await chrome.runtime.sendMessage({
                  action: 'focusTab',
                  tabId: tabId
                });
                if (result.success) {
                  break; // Focus first valid tab
                }
              } catch (e) {
                console.warn(`Tab ${tabId} not found`);
              }
            }
            showNotification(t('dashboard_tasks_openedTabsForTask'), 'success');
          } catch (error) {
            console.error('Failed to open tabs:', error);
            showNotification(t('dashboard_tasks_openTabsActionFailed'), 'error');
          }
        } else {
          showNotification(t('dashboard_tasks_noTabsForTask'), 'info');
        }
      }
    }
  }, {
    category: 'tasks',
    description: 'Open tabs for selected task',
    context: 'tasks'
  });

  // Filter by status: Open (o)
  keyboardShortcuts.register('o', () => {
    applyTaskStatusFilter('open');
  }, {
    category: 'tasks',
    description: 'Filter by status: Open',
    context: 'tasks'
  });

  // Filter by status: Active (a) - only when not conflicting with global navigation
  // Since 'a' is used in 'g+a', we need to check if we're in a sequence
  keyboardShortcuts.register('a', () => {
    applyTaskStatusFilter('active');
  }, {
    category: 'tasks',
    description: 'Filter by status: Active',
    context: 'tasks'
  });

  // Filter by status: Fixed (f)
  keyboardShortcuts.register('f', () => {
    applyTaskStatusFilter('fixed');
  }, {
    category: 'tasks',
    description: 'Filter by status: Fixed',
    context: 'tasks'
  });

  // Space - Toggle task selection
  keyboardShortcuts.register(' ', (e) => {
    e.preventDefault();
    const focusedItem = keyboardShortcuts.getFocusedItem();
    if (focusedItem) {
      const taskId = focusedItem.dataset.taskId;
      if (taskId) {
        const checkbox = focusedItem.querySelector('input[type="checkbox"]');
        if (checkbox) {
          checkbox.checked = !checkbox.checked;
          checkbox.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    }
  }, {
    category: 'tasks',
    description: 'Toggle task selection',
    context: 'tasks'
  });

  // Shift+ArrowDown - Multi-select down
  keyboardShortcuts.register('arrowdown', (e) => {
    if (e.shiftKey) {
      e.preventDefault();
      multiSelectTask('down');
    } else {
      e.preventDefault();
      keyboardShortcuts.navigateFocusable('down');
    }
  }, {
    category: 'tasks',
    description: 'Navigate down (Shift to multi-select)',
    context: 'tasks',
    requireShift: false // Handle shift manually
  });

  // Shift+ArrowUp - Multi-select up
  keyboardShortcuts.register('arrowup', (e) => {
    if (e.shiftKey) {
      e.preventDefault();
      multiSelectTask('up');
    } else {
      e.preventDefault();
      keyboardShortcuts.navigateFocusable('up');
    }
  }, {
    category: 'tasks',
    description: 'Navigate up (Shift to multi-select)',
    context: 'tasks',
    requireShift: false // Handle shift manually
  });

  console.log('Tasks keyboard shortcuts registered');
}

// Helper function to apply task status filter
function applyTaskStatusFilter(status) {
  const filters = getSharedFiltersInstance();
  filters.setFilters({ ...filters.getFilters(), status: [status] }); // Also loads the view again

  const statusLabels = {
    open: t('dashboard_tasks_statusOpen'),
    active: t('dashboard_tasks_statusActive'),
    fixed: t('dashboard_tasks_statusFixed'),
    abandoned: t('dashboard_tasks_statusAbandoned')
  };
  showNotification(t('dashboard_tasks_filteringByStatus', statusLabels[status] || status), 'info');
}

// Helper function for multi-select
function multiSelectTask(direction) {
  const focusedItem = keyboardShortcuts.getFocusedItem();

  if (focusedItem) {
    // Select current item
    const currentCheckbox = focusedItem.querySelector('input[type="checkbox"]');
    if (currentCheckbox && !currentCheckbox.checked) {
      currentCheckbox.checked = true;
      currentCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  // Navigate to next/previous
  keyboardShortcuts.navigateFocusable(direction);

  // Select new focused item
  setTimeout(() => {
    const newFocusedItem = keyboardShortcuts.getFocusedItem();
    if (newFocusedItem) {
      const newCheckbox = newFocusedItem.querySelector('input[type="checkbox"]');
      if (newCheckbox && !newCheckbox.checked) {
        newCheckbox.checked = true;
        newCheckbox.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
  }, 50);
}

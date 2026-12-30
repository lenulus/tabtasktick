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
import { sendMessage } from '../../../services/utils/messages.js';
import { getChangedFields } from '../../../services/utils/changedFields.js';
import { ignoreWhileRunning } from '../../../services/utils/serialQueue.js';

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
      sendMessage({ action: 'getTasks', filters: { sortBy: 'position' } }), // The order that the user has set
      sendMessage({ action: 'getCollections' })
    ]);

    const { tasks } = tasksResponse;
    const { collections } = collectionsResponse;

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
// Task Actions
// ============================================================================

/** Shows the dialog for a new task */
export function showNewTaskModal() {
  showTaskDetailModal({ id: crypto.randomUUID() }, state.get('collections') || []);
}

/** Shows the dialog with a task as it is stored: this page may not know what was changed elsewhere */
export async function editTask(id) {
  let task;
  try {
    ({ task } = await sendMessage({ action: 'getTask', id }));
  } catch (error) {
    console.error('Failed to load task:', error);
  }

  if (task) showTaskDetailModal(task, state.get('collections') || []);
  else showNotification(t('dashboard_tasks_notFound'), 'error');
}

let shownFields = null; // What the fields said when the dialog was shown

/**
 * Changes a task and loads the view again
 * @param {string} id
 * @param {Object} updates
 * @param {string} successMessage
 * @param {string} failureMessage
 * @returns {Promise<boolean>} Whether it was changed
 */
export async function changeTask(id, updates, successMessage, failureMessage) {
  try {
    await sendMessage({ action: 'updateTask', id, updates });
  } catch (error) {
    console.error('Failed to update task:', error);
    showNotification(failureMessage, 'error');
    return false;
  }

  showNotification(successMessage, 'success');
  reloadTasksView();
  return true;
}

/**
 * Deletes a task after asking the user
 * @returns {Promise<boolean>} Whether it was deleted
 */
export async function deleteTask(id, summary) {
  if (!confirm(t('dashboard_tasks_deleteConfirm', summary))) return false;

  try {
    await sendMessage({ action: 'deleteTask', id });
  } catch (error) {
    console.error('Failed to delete task:', error);
    showNotification(t('dashboard_tasks_deleteFailed'), 'error');
    return false;
  }

  showNotification(t('dashboard_tasks_deleted'), 'success');
  reloadTasksView();
  return true;
}

/** Opens the pages that are linked to a task */
export async function openTaskTabs(task) {
  if (countLinkedTabs(task) === 0) {
    showNotification(t('dashboard_tasks_noTabsForTask'), 'info');
    return;
  }

  try {
    const { tabsOpened } = await sendMessage({ action: 'openTaskTabs', taskId: task.id });
    if (tabsOpened === 0) throw new Error('None of the tabs could be opened');
    showNotification(tPlural('dashboard_tasks_openedTabs', tabsOpened), 'success');
  } catch (error) {
    console.error('Failed to open the tabs of a task:', error);
    showNotification(t('dashboard_tasks_openTabsFailed'), 'error');
  }
}

/** Number of pages that are linked to a task. Tasks of older versions link to tabs of their collection */
export function countLinkedTabs(task) {
  return task.tabReferences?.length || task.tabIds?.length || 0;
}

export function getStatusLabel(status) {
  const labels = {
    open: t('dashboard_tasks_statusOpen'),
    active: t('dashboard_tasks_statusActive'),
    fixed: t('dashboard_tasks_statusFixed'),
    abandoned: t('dashboard_tasks_statusAbandoned')
  };
  return labels[status] || status;
}

export function getPriorityLabel(priority) {
  const labels = {
    critical: t('dashboard_tasks_priorityCritical'),
    high: t('dashboard_tasks_priorityHigh'),
    medium: t('dashboard_tasks_priorityMedium'),
    low: t('dashboard_tasks_priorityLow')
  };
  return labels[priority] || priority;
}

// ============================================================================
// Task Detail Modal
// ============================================================================

function showTaskDetailModal(task, collections) {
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
        '#saveTaskDetailBtn': ignoreWhileRunning(handleSaveTaskDetail),
        '#deleteTaskBtn': handleDeleteTask
      }
    });
  }

  // A new task cannot be deleted
  document.getElementById('deleteTaskBtn').style.display = task.createdAt ? '' : 'none';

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

  shownFields = readTaskFields();

  // Show modal
  modalService.show('taskDetailModal');
}

export function hideTaskDetailModal() {
  modalService.hide('taskDetailModal');
}

/** The fields of the dialog, as they are now */
function readTaskFields() {
  return {
    summary: document.getElementById('taskDetailSummary').value.trim(),
    notes: document.getElementById('taskDetailNotes').value.trim(),
    status: document.getElementById('taskDetailStatus').value,
    priority: document.getElementById('taskDetailPriority').value,
    dueDate: document.getElementById('taskDetailDueDate').value || null,
    collectionId: document.getElementById('taskDetailCollection').value || null,
    tags: document.getElementById('taskDetailTags').value
      .split(',')
      .map(tag => tag.trim())
      .filter(tag => tag.length > 0)
  };
}

async function handleSaveTaskDetail() {
  const taskId = document.getElementById('taskDetailId').value;
  const taskData = readTaskFields();

  if (!taskData.summary) {
    showNotification(t('dashboard_tasks_summaryRequired'), 'error');
    return;
  }

  const isNewTask = !(state.get('tasks') || []).some(task => task.id === taskId);

  if (!isNewTask) {
    const updates = getChangedFields(shownFields, taskData);
    if (await changeTask(taskId, updates, t('dashboard_tasks_updated'), t('dashboard_tasks_updateFailed'))) {
      hideTaskDetailModal();
    }
    return;
  }

  try {
    await sendMessage({ action: 'createTask', params: taskData });
    showNotification(t('dashboard_tasks_created'), 'success');
    hideTaskDetailModal();
    reloadTasksView();
  } catch (error) {
    console.error('Error creating task:', error);
    showNotification(t('dashboard_tasks_createFailed'), 'error');
  }
}

async function handleDeleteTask() {
  const taskId = document.getElementById('taskDetailId').value;
  const summary = document.getElementById('taskDetailSummary').value;

  if (await deleteTask(taskId, summary)) hideTaskDetailModal();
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
      setSelected(checkbox, checked);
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
    try {
      await sendMessage(message);
      done++;
    } catch (error) {
      console.error(`${message.action} failed for task ${taskId}:`, error);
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

  return `<span class="priority-badge" style="background-color: ${color}; color: white;">
    ${emoji} ${escapeHtml(getPriorityLabel(priority))}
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

/** Task of the row or card that has the focus */
function getFocusedTask() {
  const id = keyboardShortcuts.getFocusedItem()?.dataset.taskId;
  return (state.get('tasks') || []).find(task => task.id === id);
}

let shortcutsRegistered = false;

export function setupTasksKeyboardShortcuts() {
  if (shortcutsRegistered) return;
  shortcutsRegistered = true;

  const register = (key, description, handler) => {
    keyboardShortcuts.register(key, handler, { category: 'tasks', description, context: 'tasks' });
  };
  const registerForTask = (key, description, handler) => {
    register(key, description, () => {
      const task = getFocusedTask();
      if (task) handler(task);
    });
  };

  register('n', t('dashboard_shortcut_newTask'), () => {
    showNewTaskModal();
    keyboardShortcuts.showShortcutToast(t('dashboard_tasks_toastCreate'));
  });
  register('c', t('dashboard_shortcut_newTask'), showNewTaskModal);

  const showDetails = task => editTask(task.id);
  registerForTask('e', t('dashboard_shortcut_editTask'), showDetails);
  registerForTask('enter', t('dashboard_shortcut_openTask'), showDetails);
  registerForTask('d', t('dashboard_shortcut_deleteTask'), task => deleteTask(task.id, task.summary));
  registerForTask('t', t('dashboard_shortcut_openTaskTabs'), openTaskTabs);

  ['low', 'medium', 'high', 'critical'].forEach((priority, index) => {
    registerForTask(String(index + 1), t('dashboard_shortcut_setPriority', getPriorityLabel(priority)), task => changeTask(task.id, { priority },
      t('dashboard_tasks_prioritySet', getPriorityLabel(priority)), t('dashboard_tasks_updatePriorityFailed')));
  });

  const statusCycle = ['open', 'active', 'fixed'];
  registerForTask('s', t('dashboard_shortcut_nextStatus', statusCycle.map(getStatusLabel).join(' → ')), task => {
    const status = statusCycle[(statusCycle.indexOf(task.status) + 1) % statusCycle.length];
    changeTask(task.id, { status },
      t('dashboard_tasks_statusChanged', getStatusLabel(status)), t('dashboard_tasks_statusUpdateFailed'));
  });

  for (const [key, status] of [['o', 'open'], ['a', 'active'], ['f', 'fixed']]) {
    register(key, t('dashboard_shortcut_filterStatus', getStatusLabel(status)), () => applyTaskStatusFilter(status));
  }

  register(' ', t('dashboard_shortcut_selectTask'), () => {
    const checkbox = keyboardShortcuts.getFocusedItem()?.querySelector('input[type="checkbox"]');
    if (checkbox) setSelected(checkbox, !checkbox.checked);
  });
  register('arrowdown', t('dashboard_shortcut_downSelect'), e => navigateTasks('down', e.shiftKey));
  register('arrowup', t('dashboard_shortcut_upSelect'), e => navigateTasks('up', e.shiftKey));
}

// Helper function to apply task status filter
function applyTaskStatusFilter(status) {
  const filters = getSharedFiltersInstance();
  filters.setFilters({ ...filters.getFilters(), status: [status] }); // Also loads the view again

  showNotification(t('dashboard_tasks_filteringByStatus', getStatusLabel(status)), 'info');
}

/** Moves the focus to the next or previous task. With Shift, both that one and the current one are selected */
function navigateTasks(direction, select) {
  const selectFocused = () => {
    const checkbox = keyboardShortcuts.getFocusedItem()?.querySelector('input[type="checkbox"]');
    if (checkbox) setSelected(checkbox, true);
  };

  if (select) selectFocused();
  keyboardShortcuts.navigateFocusable(direction);
  if (select) selectFocused();
}

function setSelected(checkbox, checked) {
  checkbox.checked = checked;
  checkbox.dispatchEvent(new Event('change', { bubbles: true }));
}

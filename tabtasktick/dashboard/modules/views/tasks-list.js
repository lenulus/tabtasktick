// Tasks List View Module
// Desktop-optimized table view with inline editing and keyboard navigation

import state from '../core/state.js';
import { showNotification } from '../core/shared-utils.js';
import {
  loadTasksData,
  changeTask,
  deleteTask,
  openTaskTabs,
  getPriorityLabel,
  getStatusLabel,
  showNewTaskModal,
  editTask,
  setupBulkActions,
  renderEmptyState,
  setupTasksKeyboardShortcuts
} from './tasks-base.js';
import keyboardShortcuts from '../keyboard-shortcuts.js';
import { sortTasks } from '../../../services/selection/selectTasks.js';
import { t, tPlural } from '../../../services/utils/i18n.js';
import { escapeHtml } from '../../../services/utils/html.js';
import { formatDueDate, isOverdue, toDateInputValue } from '../../../services/utils/dueDate.js';
import { sendMessage } from '../../../services/utils/messages.js';
import { countLinkedTabs } from '../../../services/utils/tab-snapshot.js';

// ============================================================================
// Main Load Function
// ============================================================================

export async function loadListView() {
  try {
    const { tasks, collections } = await loadTasksData();

    // Apply sorting
    const { sortBy, sortDirection } = state.get('taskSortConfig') || {};
    const collectionNames = new Map(collections.map(c => [c.id, c.name]));
    const sorted = sortBy ? sortTasks(tasks, sortBy, sortDirection, { collectionNames }) : tasks;

    // Render the list
    renderListView(sorted, collections);

    // Setup event listeners
    setupListEventListeners();
    setupRowDragAndDrop();

    setupTasksKeyboardShortcuts();
    keyboardShortcuts.setFocusableItems(document.querySelectorAll('.task-row'));

  } catch (error) {
    console.error('Error loading List view:', error);
    showNotification(t('dashboard_tasks_loadFailed'), 'error');
    renderListError(error.message);
  }
}

// ============================================================================
// Rendering Functions
// ============================================================================

function renderListView(tasks, collections) {
  const container = document.getElementById('tasksListContainer');
  if (!container) {
    console.error('List container not found');
    return;
  }

  if (tasks.length === 0) {
    container.innerHTML = renderEmptyState((state.get('tasks') || []).length > 0 ? 'no-results' : 'empty');
    return;
  }

  // Create collection map for quick lookup
  const collectionMap = new Map(collections.map(c => [c.id, c]));

  // Get current sort config
  const sortConfig = state.get('taskSortConfig') || {};

  let html = `
    <div class="tasks-list-table-wrapper">
      <table class="tasks-list-table">
        <thead class="tasks-list-header">
          <tr>
            <th class="col-checkbox">
              <input type="checkbox" id="selectAllTasks" title="${t('dashboard_tasks_selectAll')}">
            </th>
            <th class="col-drag">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                <line x1="3" y1="12" x2="21" y2="12"></line>
                <line x1="3" y1="6" x2="21" y2="6"></line>
                <line x1="3" y1="18" x2="21" y2="18"></line>
              </svg>
            </th>
            <th class="col-task sortable ${sortConfig.sortBy === 'alpha' ? 'sorted' : ''}" data-sort="alpha">
              ${t('dashboard_tasks_colTask')}
              ${renderSortIndicator('alpha', sortConfig)}
            </th>
            <th class="col-collection sortable ${sortConfig.sortBy === 'collection' ? 'sorted' : ''}" data-sort="collection">
              ${t('dashboard_tasks_colCollection')}
              ${renderSortIndicator('collection', sortConfig)}
            </th>
            <th class="col-priority sortable ${sortConfig.sortBy === 'priority' ? 'sorted' : ''}" data-sort="priority">
              ${t('dashboard_tasks_colPriority')}
              ${renderSortIndicator('priority', sortConfig)}
            </th>
            <th class="col-status">${t('dashboard_tasks_colStatus')}</th>
            <th class="col-due-date sortable ${sortConfig.sortBy === 'dueDate' ? 'sorted' : ''}" data-sort="dueDate">
              ${t('dashboard_tasks_colDueDate')}
              ${renderSortIndicator('dueDate', sortConfig)}
            </th>
            <th class="col-actions">${t('dashboard_tasks_colActions')}</th>
          </tr>
        </thead>
        <tbody class="tasks-list-body">
  `;

  tasks.forEach(task => {
    html += renderListRow(task, collectionMap);
  });

  html += `
        </tbody>
      </table>
    </div>
  `;

  container.innerHTML = html;
}

function renderSortIndicator(columnSort, sortConfig) {
  if (sortConfig.sortBy !== columnSort) {
    return '<span class="sort-indicator"></span>';
  }

  const icon = sortConfig.sortDirection === 'desc'
    ? '<span class="sort-indicator">▼</span>'
    : '<span class="sort-indicator">▲</span>';

  return icon;
}

function renderListRow(task, collectionMap) {
  const collection = collectionMap.get(task.collectionId);
  const collectionName = collection
    ? `${collection.isActive ? '🟢 ' : ''}${escapeHtml(collection.name)}`
    : `<span style="color: #999;">${t('dashboard_tasks_uncategorized')}</span>`;

  const dueDate = task.dueDate ? formatDueDate(task.dueDate) : '-';
  const dueDateClass = isOverdue(task.dueDate) ? 'overdue' : '';

  const priorityColors = {
    critical: '#f5576c',
    high: '#fa709a',
    medium: '#667eea',
    low: '#4facfe'
  };

  const priorityColor = priorityColors[task.priority] || priorityColors.medium;

  const tabCount = countLinkedTabs(task);

  return `
    <tr class="task-row"
        data-task-id="${escapeHtml(task.id)}"
        draggable="true">
      <td class="col-checkbox">
        <input type="checkbox"
               class="task-checkbox"
               data-task-id="${escapeHtml(task.id)}">
      </td>
      <td class="col-drag">
        <span class="drag-handle" title="${t('dashboard_tasks_dragReorder')}">⋮</span>
      </td>
      <td class="col-task" data-field="summary">
        <span class="task-summary">${escapeHtml(task.summary)}</span>
        ${tabCount > 0 ? `<span class="tab-count-badge">${escapeHtml(tPlural('dashboard_tasks_tabCount', tabCount))}</span>` : ''}
      </td>
      <td class="col-collection">
        ${collectionName}
      </td>
      <td class="col-priority" data-field="priority">
        <span class="priority-badge-small" style="background-color: ${priorityColor}">
          ${escapeHtml(getPriorityLabel(task.priority))}
        </span>
      </td>
      <td class="col-status" data-field="status">
        <span class="status-badge-small">
          ${escapeHtml(getStatusLabel(task.status))}
        </span>
      </td>
      <td class="col-due-date ${dueDateClass}" data-field="dueDate">
        ${escapeHtml(dueDate)}
      </td>
      <td class="col-actions">
        <div class="row-actions">
          <button class="btn-icon" data-action="edit" data-task-id="${escapeHtml(task.id)}" title="${t('dashboard_tasks_actionEdit')}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
            </svg>
          </button>
          <button class="btn-icon" data-action="delete" data-task-id="${escapeHtml(task.id)}" title="${t('dashboard_tasks_actionDelete')}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
            </svg>
          </button>
          ${tabCount > 0 ? `
          <button class="btn-icon" data-action="open-tabs" data-task-id="${escapeHtml(task.id)}" title="${t('dashboard_tasks_actionOpenTabs')}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
              <polyline points="15 3 21 3 21 9"></polyline>
              <line x1="10" y1="14" x2="21" y2="3"></line>
            </svg>
          </button>
          ` : ''}
        </div>
      </td>
    </tr>
  `;
}

function renderListError(message) {
  const container = document.getElementById('tasksListContainer');
  if (!container) return;

  container.innerHTML = renderEmptyState('error', message);
}

// ============================================================================
// Event Listeners
// ============================================================================

let listenersAttached = false;

/** Attaches the listeners once, as the container stays when the list is loaded again */
function setupListEventListeners() {
  const container = document.getElementById('tasksListContainer');
  if (!container || listenersAttached) return;
  listenersAttached = true;

  setupBulkActions(container);

  // Column sorting
  container.addEventListener('click', (e) => {
    const header = e.target.closest('th.sortable');
    if (!header) return;

    const sortBy = header.dataset.sort;
    handleColumnSort(sortBy);
  });

  // Row actions
  container.addEventListener('click', async (e) => {
    const button = e.target.closest('button[data-action]');
    if (!button) return;

    const action = button.dataset.action;
    const taskId = button.dataset.taskId;

    e.preventDefault();
    e.stopPropagation();

    await handleRowAction(action, taskId);
  });

  // Double-click inline editing
  container.addEventListener('dblclick', (e) => {
    const cell = e.target.closest('td[data-field]');
    if (!cell) return;

    const field = cell.dataset.field;
    const row = cell.closest('.task-row');
    const taskId = row?.dataset.taskId;

    if (taskId) {
      handleInlineEdit(cell, field, taskId);
    }
  });

  // Handle "Create Your First Task" button
  container.addEventListener('click', (e) => {
    if (e.target.id === 'createFirstTask' || e.target.closest('#createFirstTask')) {
      showNewTaskModal();
    }
  });
}

// ============================================================================
// Column Sorting
// ============================================================================

function handleColumnSort(sortBy) {
  const currentConfig = state.get('taskSortConfig') || {};

  let sortDirection = sortBy === 'priority' ? 'desc' : 'asc'; // The most important tasks first
  if (currentConfig.sortBy === sortBy) {
    // Toggle direction if clicking the same column
    sortDirection = currentConfig.sortDirection === 'asc' ? 'desc' : 'asc';
  }

  const newConfig = { sortBy, sortDirection };
  state.set('taskSortConfig', newConfig);

  // Reload with new sort
  loadListView();
}

// ============================================================================
// Inline Editing
// ============================================================================

function handleInlineEdit(cell, field, taskId) {
  const tasks = state.get('tasks') || [];
  const task = tasks.find(tk => tk.id === taskId);
  if (!task) return;

  const currentValue = field === 'dueDate' ? toDateInputValue(task.dueDate) : task[field];
  let input;

  // Create appropriate input based on field type
  switch (field) {
  case 'summary':
    input = document.createElement('input');
    input.type = 'text';
    input.value = currentValue || '';
    break;

  case 'priority':
    input = document.createElement('select');
    input.innerHTML = `
        <option value="low" ${currentValue === 'low' ? 'selected' : ''}>${t('dashboard_tasks_priorityLow')}</option>
        <option value="medium" ${currentValue === 'medium' ? 'selected' : ''}>${t('dashboard_tasks_priorityMedium')}</option>
        <option value="high" ${currentValue === 'high' ? 'selected' : ''}>${t('dashboard_tasks_priorityHigh')}</option>
        <option value="critical" ${currentValue === 'critical' ? 'selected' : ''}>${t('dashboard_tasks_priorityCritical')}</option>
      `;
    break;

  case 'status':
    input = document.createElement('select');
    input.innerHTML = `
        <option value="open" ${currentValue === 'open' ? 'selected' : ''}>${t('dashboard_tasks_statusOpen')}</option>
        <option value="active" ${currentValue === 'active' ? 'selected' : ''}>${t('dashboard_tasks_statusActive')}</option>
        <option value="fixed" ${currentValue === 'fixed' ? 'selected' : ''}>${t('dashboard_tasks_statusFixed')}</option>
        <option value="abandoned" ${currentValue === 'abandoned' ? 'selected' : ''}>${t('dashboard_tasks_statusAbandoned')}</option>
      `;
    break;

  case 'dueDate':
    input = document.createElement('input');
    input.type = 'date';
    input.value = currentValue;
    break;

  default:
    return;
  }

  input.className = 'inline-edit-input';

  // Save original content
  const originalContent = cell.innerHTML;

  // Replace cell content with input
  cell.innerHTML = '';
  cell.appendChild(input);
  input.focus();

  // Save on blur or Enter. Removing the input ends in a blur as well, which must not save (again)
  let isDone = false;
  const save = async () => {
    if (isDone) return;
    isDone = true;
    const newValue = input.value;

    // Revert if no change
    if (newValue === currentValue || (field === 'summary' && !newValue.trim())) {
      cell.innerHTML = originalContent;
      return;
    }

    const isSaved = await changeTask(taskId, { [field]: newValue },
      t('dashboard_tasks_updated'), t('dashboard_tasks_updateFailed'));
    if (!isSaved) cell.innerHTML = originalContent;
  };

  input.addEventListener('blur', save);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      save();
    } else if (e.key === 'Escape') {
      isDone = true;
      cell.innerHTML = originalContent;
    }
  });
}

// ============================================================================
// Drag and Drop for Reordering
// ============================================================================

let draggedRow = null;
let isMoved = false;

function setupRowDragAndDrop() {
  const rows = document.querySelectorAll('.task-row');

  rows.forEach(row => {
    row.addEventListener('dragstart', handleRowDragStart);
    row.addEventListener('dragover', handleRowDragOver);
    row.addEventListener('drop', handleRowDrop);
    row.addEventListener('dragend', handleRowDragEnd);
  });
}

function handleRowDragStart(e) {
  draggedRow = e.currentTarget;
  isMoved = false;

  draggedRow.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
}

function handleRowDragOver(e) {
  if (!draggedRow) return; // Something else is dragged, such as a file
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';

  const targetRow = e.currentTarget;
  if (targetRow === draggedRow) return;

  // The row moves along while it is dragged
  const rect = targetRow.getBoundingClientRect();
  const isAbove = e.clientY < rect.top + rect.height / 2;
  targetRow.parentNode.insertBefore(draggedRow, isAbove ? targetRow : targetRow.nextSibling);
  isMoved = true;
}

function handleRowDrop(e) {
  e.preventDefault();
  e.stopPropagation();
}

async function handleRowDragEnd(e) {
  draggedRow.classList.remove('dragging');
  draggedRow = null;
  if (!isMoved) return;

  if (e.dataTransfer.dropEffect === 'none') { // Cancelled, or dropped elsewhere
    loadListView();
    return;
  }

  // The order that is shown now replaces the one by column
  const taskIds = [...document.querySelectorAll('.task-row')].map(row => row.dataset.taskId);
  state.set('taskSortConfig', {});

  try {
    await sendMessage({ action: 'reorderTasks', taskIds });
  } catch (error) {
    console.error('Failed to save the order of the tasks:', error);
    showNotification(t('dashboard_tasks_reorderFailed'), 'error');
  }
  loadListView();
}

// ============================================================================
// Row Actions
// ============================================================================

async function handleRowAction(action, taskId) {
  const tasks = state.get('tasks') || [];
  const task = tasks.find(tk => tk.id === taskId);

  if (!task) {
    showNotification(t('dashboard_tasks_notFound'), 'error');
    return;
  }

  switch (action) {
  case 'edit':
    await editTask(taskId);
    break;

  case 'delete':
    await deleteTask(taskId, task.summary);
    break;

  case 'open-tabs':
    await openTaskTabs(task);
    break;

  default:
    console.warn('Unknown action:', action);
  }
}

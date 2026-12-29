// Tasks Kanban View Module
// Kanban board with drag-and-drop status changes

import state from '../core/state.js';
import { showNotification } from '../core/shared-utils.js';
import {
  loadTasksData,
  openTaskTabs,
  countLinkedTabs,
  getStatusLabel,
  showNewTaskModal,
  showTaskDetailModal,
  renderPriorityBadge,
  renderDueDate,
  renderEmptyState,
  setupTasksKeyboardShortcuts
} from './tasks-base.js';
import keyboardShortcuts from '../keyboard-shortcuts.js';
import { t, tPlural } from '../../../services/utils/i18n.js';
import { escapeHtml, safeColor } from '../../../services/utils/html.js';
import { sendMessage } from '../../../services/utils/messages.js';

// Kanban columns, one for each status
const KANBAN_COLUMNS = [
  { id: 'open', color: '#667eea' },
  { id: 'active', color: '#4facfe' },
  { id: 'fixed', color: '#43e97b' },
  { id: 'abandoned', color: '#999' }
];

// ============================================================================
// Main Load Function
// ============================================================================

export async function loadKanbanView() {
  try {
    const { tasks, collections } = await loadTasksData();

    // Render the Kanban board
    renderKanbanBoard(tasks, collections);

    // Setup drag-and-drop
    setupDragAndDrop();

    // Setup event listeners
    setupKanbanEventListeners();

    setupTasksKeyboardShortcuts();
    keyboardShortcuts.setFocusableItems(document.querySelectorAll('.kanban-card'));

  } catch (error) {
    console.error('Error loading Kanban view:', error);
    showNotification(t('dashboard_tasks_loadFailed'), 'error');
    renderKanbanError(error.message);
  }
}

// ============================================================================
// Rendering Functions
// ============================================================================

function renderKanbanBoard(tasks, collections) {
  const container = document.getElementById('tasksKanbanContainer');
  if (!container) {
    console.error('Kanban container not found');
    return;
  }

  // Group tasks by status
  const tasksByStatus = KANBAN_COLUMNS.reduce((acc, column) => {
    acc[column.id] = tasks.filter(task => task.status === column.id);
    return acc;
  }, {});

  // Render board
  let html = '<div class="kanban-board">';

  KANBAN_COLUMNS.forEach(column => {
    const columnTasks = tasksByStatus[column.id] || [];
    const columnTitle = getStatusLabel(column.id);

    html += `
      <div class="kanban-column" data-status="${escapeHtml(column.id)}">
        <div class="kanban-column-header" style="background-color: ${safeColor(column.color, '#999')}">
          <h3>${escapeHtml(columnTitle)}</h3>
          <span class="kanban-column-count">${columnTasks.length}</span>
        </div>
        <div class="kanban-column-content" data-status="${escapeHtml(column.id)}">
    `;

    if (columnTasks.length === 0) {
      html += `
        <div class="kanban-empty-state">
          <p>${escapeHtml(t('dashboard_tasks_columnEmpty', columnTitle.toLowerCase()))}</p>
        </div>
      `;
    } else {
      columnTasks.forEach(task => {
        html += renderKanbanCard(task, collections);
      });
    }

    html += `
        </div>
      </div>
    `;
  });

  html += '</div>';

  container.innerHTML = html;
}

function renderKanbanCard(task, collections) {
  const collection = collections.find(c => c.id === task.collectionId);
  const collectionBadge = collection
    ? `<span class="collection-badge">
         ${collection.isActive ? '🟢 ' : ''}${escapeHtml(collection.name)}
       </span>`
    : '';

  const dueDateHtml = renderDueDate(task.dueDate);
  const tabCount = countLinkedTabs(task);

  return `
    <div class="kanban-card"
         data-task-id="${escapeHtml(task.id)}"
         role="group"
         aria-label="${escapeHtml(task.summary)}"
         draggable="true">
      <div class="kanban-card-header">
        ${renderPriorityBadge(task.priority)}
        ${collectionBadge}
      </div>
      <div class="kanban-card-body">
        <h4 class="kanban-card-title">${escapeHtml(task.summary)}</h4>
        ${task.notes ? `<p class="kanban-card-notes">${escapeHtml(task.notes.substring(0, 100))}${task.notes.length > 100 ? '...' : ''}</p>` : ''}
      </div>
      <div class="kanban-card-footer">
        ${dueDateHtml}
        ${tabCount > 0 ? `<span class="tab-count">${escapeHtml(tPlural('dashboard_tasks_tabCount', tabCount))}</span>` : ''}
      </div>
      <div class="kanban-card-actions">
        <button class="btn-icon" data-action="edit" data-task-id="${escapeHtml(task.id)}" title="${t('dashboard_tasks_actionEdit')}">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
          </svg>
        </button>
        <button class="btn-icon" data-action="open-tabs" data-task-id="${escapeHtml(task.id)}" title="${t('dashboard_tasks_actionOpenTabs')}">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path>
            <polyline points="15 3 21 3 21 9"></polyline>
            <line x1="10" y1="14" x2="21" y2="3"></line>
          </svg>
        </button>
      </div>
    </div>
  `;
}

function renderKanbanError(message) {
  const container = document.getElementById('tasksKanbanContainer');
  if (!container) return;

  container.innerHTML = renderEmptyState('error', message);
}

// ============================================================================
// Drag and Drop
// ============================================================================

let draggedCard = null;
let draggedTaskId = null;
let originalStatus = null;

function setupDragAndDrop() {
  const columns = document.querySelectorAll('.kanban-column-content');

  columns.forEach(column => {
    // Drag over - allow drop
    column.addEventListener('dragover', handleDragOver);

    // Drop - update status
    column.addEventListener('drop', handleDrop);

    // Drag leave - cleanup
    column.addEventListener('dragleave', handleDragLeave);
  });

  // Setup drag start on all cards
  const cards = document.querySelectorAll('.kanban-card');
  cards.forEach(card => {
    card.addEventListener('dragstart', handleDragStart);
    card.addEventListener('dragend', handleDragEnd);
  });
}

function handleDragStart(e) {
  draggedCard = e.target;
  draggedTaskId = e.target.dataset.taskId;

  // Find original status
  const column = e.target.closest('.kanban-column-content');
  originalStatus = column?.dataset.status;

  // Add dragging class for visual feedback
  e.target.classList.add('dragging');

  // Set drag data
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/html', e.target.innerHTML);
}

function handleDragEnd(e) {
  e.target.classList.remove('dragging');

  // Remove drop zone highlights
  document.querySelectorAll('.kanban-column-content').forEach(col => {
    col.classList.remove('drag-over');
  });

  draggedCard = null;
  draggedTaskId = null;
  originalStatus = null;
}

function handleDragOver(e) {
  if (e.preventDefault) {
    e.preventDefault(); // Allow drop
  }

  e.dataTransfer.dropEffect = 'move';

  // Add visual feedback
  const column = e.currentTarget;
  column.classList.add('drag-over');

  return false;
}

function handleDragLeave(e) {
  const column = e.currentTarget;

  // Only remove if leaving the column (not just entering a child element)
  if (!column.contains(e.relatedTarget)) {
    column.classList.remove('drag-over');
  }
}

async function handleDrop(e) {
  if (e.stopPropagation) {
    e.stopPropagation(); // Prevent browser default
  }

  const column = e.currentTarget;
  column.classList.remove('drag-over');

  if (!draggedCard || !draggedTaskId) {
    return false;
  }

  const newStatus = column.dataset.status;

  // The end of dragging clears these while the change is being saved
  const taskId = draggedTaskId;
  const previousStatus = originalStatus;

  // Don't do anything if dropped in the same column
  if (newStatus === originalStatus) {
    return false;
  }

  // Optimistic UI update - move the card immediately
  column.appendChild(draggedCard);

  // Update the count badges
  updateColumnCounts();

  try {
    // Update the task status via backend
    await sendMessage({ action: 'updateTask', id: taskId, updates: { status: newStatus } });
    state.set('tasks', (state.get('tasks') || []).map(task => (task.id === taskId ? { ...task, status: newStatus } : task)));
    showNotification(t('dashboard_tasks_movedTo', getStatusLabel(newStatus)), 'success');
  } catch (error) {
    console.error('Error updating task status:', error);
    rollbackCardMove(taskId, previousStatus);
    showNotification(t('dashboard_tasks_statusUpdateFailed'), 'error');
  }

  return false;
}

function updateColumnCounts() {
  document.querySelectorAll('.kanban-column').forEach(column => {
    const status = column.dataset.status;
    const content = column.querySelector('.kanban-column-content');
    const count = content.querySelectorAll('.kanban-card').length;
    const countBadge = column.querySelector('.kanban-column-count');

    if (countBadge) {
      countBadge.textContent = count;
    }

    // Show/hide empty state
    const emptyState = content.querySelector('.kanban-empty-state');
    if (count === 0 && !emptyState) {
      const statusLabel = getStatusLabel(status).toLowerCase();
      content.innerHTML = `
        <div class="kanban-empty-state">
          <p>${escapeHtml(t('dashboard_tasks_columnEmpty', statusLabel))}</p>
        </div>
      `;
    } else if (count > 0 && emptyState) {
      emptyState.remove();
    }
  });
}

function rollbackCardMove(taskId, originalStatus) {
  console.log('Rolling back card move to:', originalStatus);

  // Find the card
  const card = document.querySelector(`[data-task-id="${taskId}"]`);
  if (!card) return;

  // Find the original column
  const originalColumn = document.querySelector(`.kanban-column-content[data-status="${originalStatus}"]`);
  if (!originalColumn) return;

  // Move it back
  originalColumn.appendChild(card);

  // Update counts
  updateColumnCounts();
}

// ============================================================================
// Event Listeners
// ============================================================================

let listenersAttached = false;

/** Attaches the listeners once, as the container stays when the board is loaded again */
function setupKanbanEventListeners() {
  const container = document.getElementById('tasksKanbanContainer');
  if (!container || listenersAttached) return;
  listenersAttached = true;

  // Delegate action buttons
  container.addEventListener('click', async (e) => {
    const button = e.target.closest('button[data-action]');
    if (!button) return;

    const action = button.dataset.action;
    const taskId = button.dataset.taskId;

    e.preventDefault();
    e.stopPropagation();

    await handleKanbanAction(action, taskId);
  });

  // Card click (not on buttons) - show detail modal
  container.addEventListener('click', (e) => {
    const card = e.target.closest('.kanban-card');
    if (!card) return;

    // Don't trigger if clicking on buttons
    if (e.target.closest('button')) return;

    const taskId = card.dataset.taskId;
    const tasks = state.get('tasks') || [];
    const task = tasks.find(t => t.id === taskId);

    if (task) {
      showTaskDetailModal(task, state.get('collections') || []);
    }
  });

  // Handle "Create Your First Task" button
  container.addEventListener('click', (e) => {
    if (e.target.id === 'createFirstTask' || e.target.closest('#createFirstTask')) {
      showNewTaskModal();
    }
  });
}

async function handleKanbanAction(action, taskId) {
  const tasks = state.get('tasks') || [];
  const task = tasks.find(tk => tk.id === taskId);

  if (!task) {
    showNotification(t('dashboard_tasks_notFound'), 'error');
    return;
  }

  switch (action) {
  case 'edit':
    showTaskDetailModal(task, state.get('collections') || []);
    break;

  case 'open-tabs':
    await openTaskTabs(task);
    break;

  default:
    console.warn('Unknown action:', action);
  }
}

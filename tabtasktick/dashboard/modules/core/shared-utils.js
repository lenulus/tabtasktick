// Shared Utilities Module
// Contains common utility functions used across different view modules

// Import state for managing selection state
import state from './state.js';
import { openDialog, closeDialog } from './dialog.js';
import { getWindowNames, setWindowNames } from '../../../services/utils/WindowNameService.js';
import { t } from '../../../services/utils/i18n.js';
import { escapeHtml } from '../../../services/utils/html.js';

// ============================================================================
// Selection of tabs on the All Tabs page
// ============================================================================

const TAB_ITEMS = '#tabsGrid .tab-card, #tabsTree .tree-tab';

/** Tab that was selected last: where a selection with the Shift key starts */
let rangeStartId = null;

/**
 * Select or deselect a tab, or all tabs from the one that was clicked last up to this one
 * @param {number} tabId
 * @param {boolean} isSelected
 * @param {boolean} [isRange=false] - Whether the Shift key was held
 */
export function handleTabSelection(tabId, isSelected, isRange = false) {
  const shownIds = getShownTabIds();
  const range = [shownIds.indexOf(rangeStartId), shownIds.indexOf(tabId)].sort((a, b) => a - b);

  if (isRange && !range.includes(-1)) {
    setTabsSelected(shownIds.slice(range[0], range[1] + 1), isSelected);
  } else {
    setTabsSelected([tabId], isSelected);
  }
  rangeStartId = tabId;
}

/** Select or deselect tabs */
export function setTabsSelected(tabIds, isSelected) {
  const selectedTabs = state.get('selectedTabs');
  tabIds.forEach(id => (isSelected ? selectedTabs.add(id) : selectedTabs.delete(id)));
  state.set('selectedTabs', selectedTabs);
  showSelection();
}

/** Select all tabs that search and filters show */
export function selectAllTabs() {
  setTabsSelected(getShownTabIds(), true);
}

/**
 * Selected tabs that are shown. Those that a search or filter hides stay selected, but the user
 * does not see them, so nothing may be done with them.
 * @returns {number[]}
 */
export function getSelectedTabIds() {
  const selectedTabs = state.get('selectedTabs');
  return getShownTabIds().filter(id => selectedTabs.has(id));
}

export function clearSelection() {
  state.set('selectedTabs', new Set());
  rangeStartId = null;
  showSelection();
}

/** Bring the tabs on the page, the checkboxes of windows and groups and the toolbar in line with the selection */
export function showSelection() {
  const selectedTabs = state.get('selectedTabs');

  document.querySelectorAll(TAB_ITEMS).forEach(item => {
    const isSelected = selectedTabs.has(parseInt(item.dataset.tabId));
    item.classList.toggle('selected', isSelected);
    if (item.matches('.tree-tab')) item.setAttribute('aria-selected', isSelected);
    item.querySelector('.tab-checkbox').checked = isSelected;
  });

  document.querySelectorAll('#tabsTree .tree-select-checkbox').forEach(checkbox => {
    const section = checkbox.closest('.tree-group, .tree-window');
    const count = section.querySelectorAll('.tree-tab').length;
    const selectedCount = section.querySelectorAll('.tree-tab.selected').length;
    checkbox.checked = selectedCount === count;
    checkbox.indeterminate = selectedCount > 0 && selectedCount < count;
  });

  const { length } = getSelectedTabIds();
  document.getElementById('bulkToolbar').hidden = length === 0;
  document.getElementById('selectedCount').textContent = length;
}

function getShownTabIds() {
  return [...document.querySelectorAll(TAB_ITEMS)].map(item => parseInt(item.dataset.tabId));
}

// Show notification to user
export function showNotification(message, type = 'success') {
  const notification = document.createElement('div');
  notification.className = `notification ${type}`;
  notification.textContent = message;
  notification.setAttribute('role', type === 'error' ? 'alert' : 'status');
  
  document.body.appendChild(notification);
  
  // Trigger animation
  setTimeout(() => notification.classList.add('show'), 10);
  
  // Remove after 3 seconds, or when a long text could be read
  setTimeout(() => {
    notification.classList.remove('show');
    setTimeout(() => notification.remove(), 300);
  }, Math.max(3000, message.length * 60));
}

// Show rename windows dialog
export async function showRenameWindowsDialog() {
  try {
    const windows = await chrome.windows.getAll({ populate: false });

    // Load existing window names from storage
    const windowNames = await getWindowNames();

    const modal = document.createElement('div');
    modal.className = 'modal';
    const close = () => {
      closeDialog(modal);
      modal.remove();
    };
    modal.innerHTML = `
    <div class="modal-content" style="max-width: 500px;">
      <div class="modal-header">
        <h3>${t('dashboard_rename_title')}</h3>
        <button class="modal-close" id="closeRenameModal">&times;</button>
      </div>
      <div class="modal-body">
        ${windows.map(win => `
          <div style="display: flex; align-items: center; gap: 12px; margin-bottom: 12px;">
            <label style="min-width: 100px; color: #6c757d; font-size: 14px;">${t('dashboard_rename_windowLabel', [String(windows.indexOf(win) + 1)])}</label>
            <input type="text"
                   class="rename-input"
                   data-window-id="${escapeHtml(win.id)}"
                   placeholder="${t('dashboard_rename_placeholder')}"
                   value="${escapeHtml(windowNames[win.id] || '')}"
                   style="flex: 1; padding: 8px 12px; border: 1px solid #e9ecef; border-radius: 6px; font-size: 14px;">
          </div>
        `).join('')}
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary" id="cancelRename">${t('common_cancel')}</button>
        <button class="btn btn-primary" id="saveWindowNames">${t('dashboard_rename_save')}</button>
      </div>
    </div>
  `;

    document.body.appendChild(modal);
    openDialog(modal, close);

    // Handle save
    document.getElementById('saveWindowNames').addEventListener('click', async () => {
      const inputs = modal.querySelectorAll('.rename-input');
      const updatedNames = { ...windowNames };

      inputs.forEach(input => {
        const windowId = parseInt(input.dataset.windowId);
        const name = input.value.trim();

        if (name) {
          updatedNames[windowId] = name;
        } else {
          delete updatedNames[windowId];
        }
      });

      // Save to storage via service
      await setWindowNames(updatedNames);

      close();
      showNotification(t('dashboard_notify_windowNamesSaved'), 'success');

      // Refresh the tabs view to show updated window names
      updateWindowFilterDropdown();
    });
  
    // Handle cancel and close
    document.getElementById('cancelRename').addEventListener('click', close);
    document.getElementById('closeRenameModal').addEventListener('click', close);
  } catch (error) {
    console.error('showRenameWindowsDialog error:', error);
  }
}

// Update window filter dropdown (stub - actual implementation in tabs.js)
function updateWindowFilterDropdown() {
  // This is handled by the tabs module
  const event = new CustomEvent('updateWindowFilter');
  document.dispatchEvent(event);
}

/**
 * Keyboard Shortcuts System for Dashboard
 *
 * Handles keyboard navigation and shortcuts for power users.
 * Provides modal-aware and input-aware shortcut handling.
 */

import { t } from '../../services/utils/i18n.js';
import { isDialogOpen } from './core/dialog.js';

class KeyboardShortcutsManager {
  constructor() {
    this.shortcuts = new Map();
    this.sequenceBuffer = [];
    this.sequenceTimeout = null;
    this.sequenceTimeoutMs = 1000; // 1 second for sequence completion
    this.focusableItems = [];
    this.lastFocused = null; // { view, key, index } of the item that had the focus last

    // Initialize
    this.setupGlobalListener();
  }

  /**
   * Register a keyboard shortcut
   * @param {string} key - Key or key combination (e.g., 'n', 'Ctrl+a', 'g>c')
   * @param {Function} handler - Function to call when shortcut is triggered
   * @param {Object} options - Additional options (category, description, context)
   */
  register(key, handler, options = {}) {
    const {
      category = 'general',
      description = '',
      context = null, // null = global, or specify view name
      requireCtrl = false,
      requireMeta = false,
      requireShift = false,
      requireAlt = false
    } = options;

    const shortcut = {
      key: key.toLowerCase(),
      handler,
      category,
      description,
      context,
      requireCtrl,
      requireMeta,
      requireShift,
      requireAlt,
      isSequence: key.includes('>')
    };

    // Views use the same keys for different things
    this.shortcuts.set(`${context || ''}:${shortcut.key}`, shortcut);
  }

  /**
   * Get all shortcuts
   * @returns {Array} Array of all shortcuts
   */
  getAllShortcuts() {
    return [...this.shortcuts.values()];
  }

  /**
   * Setup global keyboard event listener
   */
  setupGlobalListener() {
    document.addEventListener('keydown', (e) => this.handleKeyDown(e));
    document.addEventListener('focusin', () => this.updateFocusRing());
    document.addEventListener('focusout', () => this.clearFocusRing());
    document.addEventListener('pointerdown', () => {
      this.lastFocused = null; // From here on, the mouse decides what has the focus
    });
  }

  /**
   * Handle keydown events
   * @param {KeyboardEvent} e - Keyboard event
   */
  handleKeyDown(e) {
    // Check if we should ignore this event
    if (this.shouldIgnoreEvent(e)) return;

    const key = e.key.toLowerCase();
    const hasModifier = e.ctrlKey || e.metaKey || e.altKey;

    // Handle sequence shortcuts (e.g., 'g>c' for go to collections)
    if (this.sequenceBuffer.length > 0 && !hasModifier) {
      this.handleSequence(key, e);
      return;
    }

    // Check for sequence start
    if (!hasModifier && this.isSequenceStart(key)) {
      this.startSequence(key);
      e.preventDefault();
      return;
    }

    // Check for direct shortcuts
    const shortcut = this.findMatchingShortcut(key, e);
    if (shortcut) {
      e.preventDefault();
      shortcut.handler(e);
    }
  }

  /**
   * Check if event should be ignored (typing in input, dialog open, etc.)
   * @param {KeyboardEvent} e - Keyboard event
   * @returns {boolean}
   */
  shouldIgnoreEvent(e) {
    if (e.isComposing || isDialogOpen()) return true;
    if (e.key === 'Escape') return false;

    const { target } = e;
    if (target.isContentEditable
      || target.matches('textarea, select, input:not([type="checkbox"]):not([type="radio"])')) {
      return true;
    }

    // These keys operate the button, link or checkbox that has the focus
    return (e.key === 'Enter' || e.key === ' ') && target.closest('a[href], button, input, [role="button"]') !== null;
  }

  /**
   * Check if key is the start of a sequence
   * @param {string} key - Key pressed
   * @returns {boolean}
   */
  isSequenceStart(key) {
    return this.getAllShortcuts().some(shortcut => shortcut.key.startsWith(`${key}>`));
  }

  /**
   * Start a key sequence
   * @param {string} key - First key in sequence
   */
  startSequence(key) {
    this.sequenceBuffer = [key];

    // Clear any existing timeout
    if (this.sequenceTimeout) {
      clearTimeout(this.sequenceTimeout);
    }

    // Set timeout to clear sequence buffer
    this.sequenceTimeout = setTimeout(() => {
      this.sequenceBuffer = [];
    }, this.sequenceTimeoutMs);
  }

  /**
   * Handle sequence continuation
   * @param {string} key - Next key in sequence
   * @param {KeyboardEvent} e - Keyboard event
   */
  handleSequence(key, e) {
    this.sequenceBuffer.push(key);
    const sequenceKey = this.sequenceBuffer.join('>');

    // Check if this completes a sequence
    const shortcut = this.shortcuts.get(`:${sequenceKey}`);
    if (shortcut) {
      e.preventDefault();
      shortcut.handler(e);
      this.sequenceBuffer = [];
      clearTimeout(this.sequenceTimeout);
      return;
    }

    // Check if this could be part of a longer sequence
    if (!this.isSequenceStart(sequenceKey)) {
      // Not a valid sequence, clear buffer
      this.sequenceBuffer = [];
      clearTimeout(this.sequenceTimeout);
    }
  }

  /**
   * Find a matching shortcut
   *
   * Ctrl, Cmd and Alt have to match exactly: Ctrl+C is copying, not the shortcut "c".
   *
   * @param {string} key - Key pressed
   * @param {KeyboardEvent} e - Keyboard event, for the modifiers
   * @returns {Object|undefined} Matching shortcut
   */
  findMatchingShortcut(key, e) {
    const currentView = this.getCurrentView();

    return this.getAllShortcuts().find(shortcut =>
      !shortcut.isSequence
      && shortcut.key === key
      && shortcut.requireCtrl === e.ctrlKey
      && shortcut.requireMeta === e.metaKey
      && shortcut.requireAlt === e.altKey
      && (!shortcut.requireShift || e.shiftKey)
      && (!shortcut.context || shortcut.context === currentView));
  }

  /**
   * Get current view
   * @returns {string} Current view name
   */
  getCurrentView() {
    const activeView = document.querySelector('.view.active');
    return activeView ? activeView.id : null;
  }

  /**
   * Move the focus through the items with the arrow keys
   * @param {string} direction - 'up' or 'down'
   * @param {number} [step=1] - How many items to go, for example the length of a row
   */
  navigateFocusable(direction, step = 1) {
    const items = this.focusableItems.filter(item => item.offsetParent !== null); // Not in collapsed sections
    const index = items.indexOf(this.getFocusedItem());
    const target = index === -1 ? 0 : index + (direction === 'down' ? step : -step);
    const next = Math.max(0, Math.min(target, items.length - 1));
    items[next]?.focus();
  }

  /**
   * Show the focus ring on the item that has the focus, if it got there with the keyboard
   */
  updateFocusRing() {
    this.clearFocusRing();

    const item = this.getFocusedItem();
    if (!item) return;

    this.lastFocused = { view: this.getCurrentView(), key: getItemKey(item), index: this.focusableItems.indexOf(item) };
    if (item.matches(':focus-visible')) {
      item.classList.add('keyboard-focused');
      this.addTooltip(item);
    }
  }

  clearFocusRing() {
    this.focusableItems.forEach(item => {
      item.classList.remove('keyboard-focused');
      this.removeTooltip(item);
    });
  }

  /**
   * Add keyboard tooltip to focused item
   * @param {Element} item - DOM element to add tooltip to
   */
  addTooltip(item) {
    // It explains how to select, which not all items allow
    if (!item.querySelector('input[type="checkbox"]')) return;

    const tooltip = document.createElement('div');
    tooltip.className = 'keyboard-tooltip';
    tooltip.textContent = t('dashboard_shortcuts_tooltip');
    item.style.position = 'relative';
    item.appendChild(tooltip);
  }

  /**
   * Remove keyboard tooltip from item
   * @param {Element} item - DOM element to remove tooltip from
   */
  removeTooltip(item) {
    const tooltip = item.querySelector('.keyboard-tooltip');
    if (tooltip) {
      tooltip.remove();
    }
  }

  /**
   * Set the items that the arrow keys go through, which Tab reaches as well.
   *
   * When a view is loaded again, the item that had the focus gets it back.
   *
   * @param {Iterable<HTMLElement>} items - Rows or cards, with the ID of what they show in their dataset
   */
  setFocusableItems(items) {
    this.focusableItems = Array.from(items);
    this.focusableItems.forEach(item => {
      item.tabIndex = 0;
    });

    if (this.lastFocused?.view === this.getCurrentView() && document.activeElement === document.body) {
      const { key, index } = this.lastFocused;
      const item = this.focusableItems.find(item => getItemKey(item) === key)
        || this.focusableItems[Math.min(index, this.focusableItems.length - 1)]; // It has been deleted
      item?.focus({ preventScroll: true });
    }
  }

  /**
   * Get the item that has the focus, or contains the element that has it
   * @returns {HTMLElement|null}
   */
  getFocusedItem() {
    return this.focusableItems.find(item => item.contains(document.activeElement)) || null;
  }

  /**
   * Show transient toast notification for shortcut use
   * @param {string} message - Message to display (e.g., "Task created (n)")
   * @param {number} duration - Duration in ms (default 2000)
   */
  showShortcutToast(message, duration = 2000) {
    // Create toast container if it doesn't exist
    let container = document.getElementById('keyboard-toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'keyboard-toast-container';
      container.className = 'keyboard-toast-container';
      document.body.appendChild(container);
    }

    // Create toast element
    const toast = document.createElement('div');
    toast.className = 'keyboard-toast';
    toast.textContent = message;
    container.appendChild(toast);

    // Trigger animation
    setTimeout(() => toast.classList.add('show'), 10);

    // Remove after duration
    setTimeout(() => {
      toast.classList.remove('show');
      setTimeout(() => toast.remove(), 300);
    }, duration);
  }
}

function getItemKey(item) {
  const { taskId, collectionId, tabId, section } = item.dataset;
  return taskId || collectionId || tabId || section;
}

// Create global instance
const keyboardShortcuts = new KeyboardShortcutsManager();

// Export
export default keyboardShortcuts;

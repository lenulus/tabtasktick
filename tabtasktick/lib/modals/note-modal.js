/**
 * Note Modal - Add Note to Tab in Collection
 *
 * Simple dialog for adding/editing notes on tabs within collections.
 * Communicates with background script via chrome.runtime.sendMessage().
 */

import { t, localizeDocument } from '../../services/utils/i18n.js';

class NoteModalController {
  constructor() {
    this.tabData = null;
    this.savedTabId = null; // ID of the tab in its collection, not Chrome's ID of the open tab
  }

  async init() {
    // Parse tab data from URL parameters
    this.tabData = this.parseUrlParams();

    if (!this.tabData || !this.tabData.tabId) {
      alert(t('modal_note_noTab'));
      window.close();
      return;
    }

    // Show main container
    document.getElementById('loading').classList.add('hidden');
    document.getElementById('main-container').classList.remove('hidden');

    // Setup event listeners
    this.setupEventListeners();

    // Load tab data
    await this.loadTab();
  }

  parseUrlParams() {
    const params = new URLSearchParams(window.location.search);
    const data = {};

    if (params.has('tabId')) {
      data.tabId = params.get('tabId');
    }

    if (params.has('url')) {
      data.url = params.get('url');
    }

    if (params.has('title')) {
      data.title = params.get('title');
    }

    return Object.keys(data).length > 0 ? data : null;
  }

  setupEventListeners() {
    // Textarea character count
    const textarea = document.getElementById('note-textarea');
    const charCount = document.getElementById('char-count');

    textarea.addEventListener('input', () => {
      const length = textarea.value.length;
      charCount.textContent = t('modal_note_charCount', String(length));

      if (length > 250) {
        charCount.classList.add('warning');
      } else {
        charCount.classList.remove('warning');
      }
    });

    // Cancel button
    const cancelBtn = document.getElementById('cancel-btn');
    cancelBtn.addEventListener('click', () => {
      window.close();
    });

    // Save button
    const saveBtn = document.getElementById('save-btn');
    saveBtn.addEventListener('click', () => {
      this.handleSave();
    });

    // Ctrl+Enter to save
    textarea.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        this.handleSave();
      }
    });
  }

  async loadTab() {
    try {
      // Get tab from storage
      const response = await chrome.runtime.sendMessage({
        action: 'getTab',
        tabId: this.tabData.tabId
      });

      if (!response || !response.success) {
        throw new Error(response?.error || t('modal_note_notFound'));
      }

      const tab = response.tab;

      // Check if tab exists in storage (must be in a collection)
      if (!tab) {
        throw new Error(t('modal_note_notInCollection'));
      }
      this.savedTabId = tab.id;

      // Display tab info
      document.getElementById('tab-title').textContent = tab.title || tab.url;
      document.getElementById('tab-url').textContent = tab.url;

      // Pre-fill existing note if any
      if (tab.note) {
        const textarea = document.getElementById('note-textarea');
        textarea.value = tab.note;

        // Update character count
        const charCount = document.getElementById('char-count');
        charCount.textContent = t('modal_note_charCount', String(tab.note.length));
      }

      // Focus textarea
      document.getElementById('note-textarea').focus();
    } catch (error) {
      console.error('Error loading tab:', error);
      alert(t('modal_note_errorMessage', error.message));
      window.close();
    }
  }

  async handleSave() {
    const textarea = document.getElementById('note-textarea');
    const note = textarea.value.trim();

    const saveBtn = document.getElementById('save-btn');
    saveBtn.disabled = true;
    saveBtn.textContent = t('modal_note_saving');

    try {
      const response = await chrome.runtime.sendMessage({
        action: 'updateTab',
        tabId: this.savedTabId,
        updates: { note }
      });

      if (!response || !response.success) {
        throw new Error(response?.error || t('modal_note_saveFailed'));
      }

      // Show success notification
      await chrome.runtime.sendMessage({
        action: 'showNotification',
        title: t('modal_note_savedTitle'),
        message: note ? t('modal_note_savedAdded') : t('modal_note_savedRemoved')
      });

      // Close window after brief delay
      setTimeout(() => {
        window.close();
      }, 300);
    } catch (error) {
      console.error('Error saving note:', error);
      alert(t('modal_note_errorMessage', error.message));
      saveBtn.disabled = false;
      saveBtn.textContent = t('modal_note_save');
    }
  }
}

// Initialize on DOM ready
document.addEventListener('DOMContentLoaded', () => {
  localizeDocument('modal_note_docTitle');
  const controller = new NoteModalController();
  controller.init();
});

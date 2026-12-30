/**
 * Note Modal - Add Note to Tab
 *
 * Adds or changes the note of a tab. Notes are kept with the tabs of collections, so for a tab that
 * is in none, the user also chooses the collection to save the tab in.
 */

import { t, localizeDocument } from '../../services/utils/i18n.js';
import { sendMessage } from '../../services/utils/messages.js';
import { isSystemTab } from '../../services/utils/windowCreation.js';

const NEW_COLLECTION = 'new';

class NoteModalController {
  constructor() {
    this.page = null; // Address and title of the open tab
    this.savedTabId = null; // ID of the tab in its collection, not Chrome's ID of the open tab
    this.isSaving = false; // Until the window closes: a second click would add the tab twice
  }

  async init() {
    const params = new URLSearchParams(window.location.search);
    const chromeTabId = params.get('tabId');
    this.page = { url: params.get('url'), title: params.get('title') };

    if (!chromeTabId) {
      alert(t('modal_note_noTab'));
      window.close();
      return;
    }

    try {
      const { tab, collection } = await sendMessage({ action: 'getTab', tabId: chromeTabId });

      if (tab) {
        this.showSavedTab(tab, collection);
      } else if (isSystemTab(this.page.url)) {
        throw new Error(t('collection_pageNotSavable'));
      } else {
        await this.showNewTab(chromeTabId);
      }
    } catch (error) {
      console.error('Error loading tab:', error);
      alert(t('modal_note_errorMessage', error.message));
      window.close();
      return;
    }

    this.setupEventListeners();
    this.updateCharCount();
    document.getElementById('loading').classList.add('hidden');
    document.getElementById('main-container').classList.remove('hidden');
    document.getElementById('note-textarea').focus();
    await this.fitWindow();
  }

  /** The tab is in a collection: shows the note that it has */
  showSavedTab(tab, collection) {
    this.savedTabId = tab.id;
    this.showPage(tab);
    document.getElementById('note-textarea').value = tab.note || '';

    if (collection) {
      document.getElementById('tab-collection').textContent = t('modal_note_inCollection', collection.name);
    }
  }

  /** The tab is in no collection: lets the user choose one */
  async showNewTab(chromeTabId) {
    this.showPage(this.page);
    document.getElementById('note-textarea').required = true;
    const fields = document.getElementById('collection-fields');
    fields.disabled = false;
    fields.classList.remove('hidden');

    const { collections } = await sendMessage({ action: 'getCollections' });
    const lastUse = collection => collection.metadata?.lastAccessed || 0;
    const select = document.getElementById('collection-select');
    for (const { id, name, isActive } of [...collections].sort((a, b) => lastUse(b) - lastUse(a))) {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = isActive ? t('modal_task_collectionActive', name) : name;
      select.appendChild(option);
    }

    // The collection of the tab's window, if it has one that is not kept up to date
    const { windowId } = await chrome.tabs.get(Number(chromeTabId)).catch(() => ({})); // May be closed by now
    const ownCollection = collections.find(collection => collection.isActive && collection.windowId === windowId);
    if (ownCollection) select.value = ownCollection.id;
    if (collections.length === 0) select.value = NEW_COLLECTION;
    this.updateNameField();
  }

  showPage({ url, title }) {
    document.getElementById('tab-title').textContent = title || url;
    document.getElementById('tab-url').textContent = url;
  }

  setupEventListeners() {
    const form = document.getElementById('note-form');
    const textarea = document.getElementById('note-textarea');
    const select = document.getElementById('collection-select');

    textarea.addEventListener('input', () => this.updateCharCount());
    textarea.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        form.requestSubmit();
      }
    });

    select.addEventListener('change', async () => {
      this.updateNameField();
      await this.fitWindow();
      if (select.value === NEW_COLLECTION) document.getElementById('collection-name').focus();
    });

    document.getElementById('cancel-btn').addEventListener('click', () => window.close());
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.handleSave();
    });
  }

  updateCharCount() {
    const { length } = document.getElementById('note-textarea').value;
    const charCount = document.getElementById('char-count');
    charCount.textContent = t('modal_note_charCount', String(length));
    charCount.classList.toggle('warning', length > 250);
  }

  /** The name is only asked for if the user creates a collection */
  updateNameField() {
    const isNew = document.getElementById('collection-select').value === NEW_COLLECTION;
    document.getElementById('collection-name').disabled = !isNew;
    document.getElementById('name-field').classList.toggle('hidden', !isNew);
  }

  /** The window is as high as the dialog needs it for a tab that is in a collection */
  async fitWindow() {
    // The heights that the browser gives as whole numbers can be one too low on high-resolution screens
    const missing = Math.ceil(document.documentElement.getBoundingClientRect().height) + 1 - window.innerHeight;
    const { id, type, height } = await chrome.windows.getCurrent();
    if (missing > 0 && type === 'popup') await chrome.windows.update(id, { height: height + missing });
  }

  async handleSave() {
    if (this.isSaving) return;

    const textarea = document.getElementById('note-textarea');
    textarea.value = textarea.value.trim();
    if (!document.getElementById('note-form').reportValidity()) return; // A new note was only spaces
    this.isSaving = true;

    const saveBtn = document.getElementById('save-btn');
    saveBtn.disabled = true;
    saveBtn.textContent = t('modal_note_saving');

    try {
      const message = await this.save(textarea.value);
      await sendMessage({ action: 'showNotification', title: t('modal_note_savedTitle'), message });

      // Close window after brief delay
      setTimeout(() => window.close(), 300);
    } catch (error) {
      console.error('Error saving note:', error);
      alert(t('modal_note_errorMessage', error.message));
      this.isSaving = false;
      saveBtn.disabled = false;
      saveBtn.textContent = t('modal_note_save');
    }
  }

  /** Saves the note, and says what was done */
  async save(note) {
    if (this.savedTabId) {
      await sendMessage({ action: 'updateTab', tabId: this.savedTabId, updates: { note } });
      return note ? t('modal_note_savedAdded') : t('modal_note_savedRemoved');
    }

    const collectionId = document.getElementById('collection-select').value;
    const target = collectionId === NEW_COLLECTION
      ? { newCollectionName: document.getElementById('collection-name').value.trim() }
      : { collectionId };
    const { collection } = await sendMessage({ action: 'addPageToCollection', params: { ...target, ...this.page, note } });
    return t('modal_note_savedInCollection', collection.name);
  }
}

// Initialize on DOM ready
document.addEventListener('DOMContentLoaded', () => {
  localizeDocument('modal_note_docTitle');
  new NoteModalController().init();
});

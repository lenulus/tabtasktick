/**
 * Task Modal - Create/Edit Task Dialog
 *
 * Opened from context menus to create tasks with pre-filled tab references.
 * Communicates with background script via chrome.runtime.sendMessage().
 */

import { t, localizeDocument } from '../../services/utils/i18n.js';
import { getTabSnapshot, getSavedTabSnapshot } from '../../services/utils/tab-snapshot.js';

class TaskModalController {
  constructor() {
    this.collections = [];
    this.thisTab = null; // Snapshot of the tab that the task is created for
    this.isThisTabLinked = true;
    this.currentCollectionTabs = [];
    this.selectedTabIds = new Set(); // Of the tabs in the collection
    this.tags = new Set();
    this.prefillData = null;
  }

  async init() {
    // Parse URL parameters for pre-fill data
    this.prefillData = this.parseUrlParams();

    // Show form, hide loading
    document.getElementById('loading').classList.add('hidden');
    document.getElementById('form-container').classList.remove('hidden');

    // Setup event listeners
    this.setupEventListeners();

    // Load data
    await this.loadCollections();

    if (this.prefillData?.url) {
      const { tabId, url, title } = this.prefillData;
      this.thisTab = await getTabSnapshot(Number(tabId)) ?? getSavedTabSnapshot({ id: null, url, title }); // Closed meanwhile
      this.renderTabReferences();
    }

    // Pre-fill form if data provided
    if (this.prefillData) {
      this.prefillForm(this.prefillData);
    }
  }

  parseUrlParams() {
    const params = new URLSearchParams(window.location.search);
    const data = {};

    if (params.has('summary')) {
      data.summary = params.get('summary');
    }

    if (params.has('tabId')) {
      data.tabId = params.get('tabId');
    }

    if (params.has('url')) {
      data.url = params.get('url');
    }

    if (params.has('title')) {
      data.title = params.get('title');
    }

    if (params.has('collectionId')) {
      data.collectionId = params.get('collectionId');
    }

    return Object.keys(data).length > 0 ? data : null;
  }

  setupEventListeners() {
    // Form submission
    const form = document.getElementById('task-form');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.handleSubmit();
    });

    // Cancel button
    const cancelBtn = document.getElementById('cancel-btn');
    cancelBtn.addEventListener('click', () => {
      window.close();
    });

    // Collection selection
    const collectionSelect = document.getElementById('collection');
    collectionSelect.addEventListener('change', (e) => {
      this.handleCollectionChange(e.target.value);
    });

    // Tag input
    const tagInput = document.getElementById('tag-input');
    const addTagBtn = document.getElementById('add-tag-btn');

    addTagBtn.addEventListener('click', () => {
      this.addTag(tagInput.value.trim());
      tagInput.value = '';
    });

    tagInput.addEventListener('keypress', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.addTag(tagInput.value.trim());
        tagInput.value = '';
      }
    });
  }

  async loadCollections() {
    try {
      const response = await chrome.runtime.sendMessage({
        action: 'getCollections'
      });

      if (!response || !response.success) {
        console.error('Failed to load collections:', response?.error);
        return;
      }

      this.collections = response.collections || [];
      this.renderCollectionsDropdown();
    } catch (error) {
      console.error('Error loading collections:', error);
    }
  }

  renderCollectionsDropdown() {
    const select = document.getElementById('collection');

    // Clear existing options except the first one (Uncategorized)
    while (select.options.length > 1) {
      select.remove(1);
    }

    // Add collection options
    this.collections.forEach(collection => {
      const option = document.createElement('option');
      option.value = collection.id;
      // Mark active collections
      if (collection.isActive) {
        option.textContent = t('modal_task_collectionActive', collection.name);
      } else {
        option.textContent = collection.name;
      }

      select.appendChild(option);
    });
  }

  async handleCollectionChange(collectionId) {
    this.currentCollectionTabs = [];
    this.selectedTabIds.clear();

    if (!collectionId) {
      this.renderTabReferences();
      return;
    }

    // Load tabs for selected collection
    try {
      const response = await chrome.runtime.sendMessage({
        action: 'getCompleteCollection',
        collectionId
      });

      if (!response || !response.success) {
        throw new Error(response?.error || 'No answer');
      }
      // Another one may have been chosen while this one was loading
      if (document.getElementById('collection').value !== collectionId) return;

      const { folders, tabs } = response.collection;
      const folderNames = new Map(folders.map(folder => [folder.id, folder.name]));
      this.currentCollectionTabs = tabs
        .filter(tab => !this.thisTab || tab.tabId !== this.thisTab.chromeTabId) // Is listed anyway
        .map(tab => ({ ...tab, folderName: folderNames.get(tab.folderId) }));

      this.renderTabReferences();
    } catch (error) {
      console.error('Error loading collection tabs:', error);
      this.renderTabReferences(t('modal_task_errorLoadingTabs'));
    }
  }

  /**
   * Lists the tab that the task is for and those of the selected collection
   * @param {string} [problem] - Why the tabs of the collection are missing
   */
  renderTabReferences(problem) {
    const container = document.getElementById('tab-references');
    container.innerHTML = '';

    if (this.thisTab) {
      container.appendChild(this.createTabReference('this-tab', t('modal_task_thisTab', this.thisTab.title), this.isThisTabLinked, isChecked => {
        this.isThisTabLinked = isChecked;
      }));
    }

    for (const tab of this.currentCollectionTabs) {
      const label = `${tab.folderName ? tab.folderName + ' › ' : ''}${tab.title || tab.url}`;
      container.appendChild(this.createTabReference(`tab-${tab.id}`, label, this.selectedTabIds.has(tab.id), isChecked => {
        if (isChecked) this.selectedTabIds.add(tab.id);
        else this.selectedTabIds.delete(tab.id);
      }));
    }

    if (this.currentCollectionTabs.length > 0) return;
    const hint = document.createElement('div');
    hint.className = 'empty-state';
    const hasCollection = document.getElementById('collection').value !== '';
    hint.textContent = problem ?? t(hasCollection ? 'modal_task_noTabsInCollection' : 'modal_task_selectCollection');
    container.appendChild(hint);
  }

  createTabReference(id, text, isChecked, onChange) {
    const item = document.createElement('div');
    item.className = 'tab-reference-item';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.id = id;
    checkbox.checked = isChecked;
    checkbox.addEventListener('change', () => onChange(checkbox.checked));

    const label = document.createElement('label');
    label.htmlFor = id;
    label.className = 'tab-reference-label';
    label.textContent = text;

    item.append(checkbox, label);
    return item;
  }

  /** Snapshots of the tabs that are ticked */
  readTabReferences() {
    return [
      ...(this.thisTab && this.isThisTabLinked ? [this.thisTab] : []),
      ...this.currentCollectionTabs.filter(tab => this.selectedTabIds.has(tab.id)).map(getSavedTabSnapshot)
    ];
  }

  prefillForm(data) {
    // Pre-fill summary
    if (data.summary) {
      document.getElementById('summary').value = data.summary;
    } else if (data.title) {
      // Use tab title as summary if no summary provided
      document.getElementById('summary').value = data.title;
    }

    // Pre-select collection if provided
    if (data.collectionId) {
      document.getElementById('collection').value = data.collectionId;
      this.handleCollectionChange(data.collectionId);
    }
  }

  addTag(tag) {
    if (!tag || this.tags.has(tag)) {
      return;
    }

    this.tags.add(tag);
    this.renderTags();
  }

  removeTag(tag) {
    this.tags.delete(tag);
    this.renderTags();
  }

  renderTags() {
    const container = document.getElementById('tags-display');
    container.innerHTML = '';

    this.tags.forEach(tag => {
      const tagEl = document.createElement('div');
      tagEl.className = 'tag';

      const tagText = document.createElement('span');
      tagText.textContent = tag;

      const removeBtn = document.createElement('button');
      removeBtn.innerHTML = '×';
      removeBtn.type = 'button';
      removeBtn.addEventListener('click', () => this.removeTag(tag));

      tagEl.appendChild(tagText);
      tagEl.appendChild(removeBtn);
      container.appendChild(tagEl);
    });
  }

  validateForm() {
    const summary = document.getElementById('summary').value.trim();
    const summaryError = document.getElementById('summary-error');

    if (!summary) {
      summaryError.classList.add('visible');
      return false;
    }

    summaryError.classList.remove('visible');
    return true;
  }

  async handleSubmit() {
    if (!this.validateForm()) {
      return;
    }

    const createBtn = document.getElementById('create-btn');
    createBtn.disabled = true;
    createBtn.textContent = t('modal_task_creating');

    try {
      const formData = {
        summary: document.getElementById('summary').value.trim(),
        notes: document.getElementById('notes').value.trim() || undefined,
        collectionId: document.getElementById('collection').value || undefined,
        priority: document.getElementById('priority').value,
        status: document.getElementById('status').value,
        dueDate: document.getElementById('dueDate').value || undefined,
        tags: Array.from(this.tags),
        tabReferences: this.readTabReferences()
      };

      const response = await chrome.runtime.sendMessage({
        action: 'createTask',
        params: formData
      });

      if (!response || !response.success) {
        throw new Error(response?.error || t('modal_task_createFailed'));
      }

      // Show success notification (via background script)
      await chrome.runtime.sendMessage({
        action: 'showNotification',
        title: t('modal_task_createdTitle'),
        message: t('modal_task_createdMessage', formData.summary)
      });

      // Close window after brief delay
      setTimeout(() => {
        window.close();
      }, 500);
    } catch (error) {
      console.error('Error creating task:', error);
      alert(t('modal_task_errorCreating', error.message));
      createBtn.disabled = false;
      createBtn.textContent = t('modal_task_create');
    }
  }
}

// Initialize on DOM ready
document.addEventListener('DOMContentLoaded', () => {
  localizeDocument('modal_task_docTitle');
  const controller = new TaskModalController();
  controller.init();
});

// Export/Import functionality for the dashboard

import { t, tPlural } from '../services/utils/i18n.js';
import { escapeHtml } from '../services/utils/html.js';
import { sendMessage } from '../services/utils/messages.js';
import { showNotification } from './modules/core/shared-utils.js';

let importedData = null;

let listenersAttached = false;

// Initialize export/import functionality
function _initExportImport() {
  // Update tab counts
  updateTabCounts();

  if (listenersAttached) return; // The page was opened before
  listenersAttached = true;

  // Export button
  document.getElementById('exportDataBtn')?.addEventListener('click', handleExport);

  // File upload handling
  const fileDropZone = document.getElementById('fileDropZone');
  const fileInput = document.getElementById('importFile');

  if (fileDropZone && fileInput) {
    fileDropZone.addEventListener('click', () => fileInput.click());

    fileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) {
        handleFileSelect(e.target.files[0]);
      }
    });

    // Drag and drop support
    fileDropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      fileDropZone.classList.add('drag-over');
    });

    fileDropZone.addEventListener('dragleave', () => {
      fileDropZone.classList.remove('drag-over');
    });

    fileDropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      fileDropZone.classList.remove('drag-over');

      if (e.dataTransfer.files && e.dataTransfer.files[0]) {
        handleFileSelect(e.dataTransfer.files[0]);
      }
    });
  }

  // Import buttons
  const confirmImportBtn = document.getElementById('confirmImport');
  const cancelImportBtn = document.getElementById('cancelImport');

  if (confirmImportBtn) {
    confirmImportBtn.addEventListener('click', handleImport);
  }

  if (cancelImportBtn) {
    cancelImportBtn.addEventListener('click', resetImport);
  }
}

// Update tab counts for export scope
async function updateTabCounts() {
  try {
    const currentWindow = await chrome.windows.getCurrent();
    const currentWindowTabs = await chrome.tabs.query({ windowId: currentWindow.id });
    const allTabs = (await chrome.tabs.query({})).filter(tab => !tab.incognito); // Private ones are not saved

    const currentWindowLabel = document.getElementById('currentWindowScopeLabel');
    const allWindowsLabel = document.getElementById('allWindowsScopeLabel');

    if (currentWindowLabel) {
      currentWindowLabel.textContent = tPlural('dashboard_backup_scopeCurrent', currentWindowTabs.length);
    }
    if (allWindowsLabel) {
      allWindowsLabel.textContent = tPlural('dashboard_backup_scopeAll', allTabs.length);
    }
  } catch (error) {
    console.error('Failed to update tab counts:', error);
  }
}

// Handle export
async function handleExport() {
  console.log('handleExport called');
  try {
    const scope = document.querySelector('input[name="exportScope"]:checked')?.value || 'all-windows';
    const format = document.querySelector('input[name="exportFormat"]:checked')?.value || 'json';

    // Get current window ID if needed
    let currentWindowId = null;
    if (scope === 'current-window') {
      const currentWindow = await chrome.windows.getCurrent();
      currentWindowId = currentWindow.id;
    }

    // Prepare options
    const options = {
      scope,
      format,
      currentWindowId,
      includeRules: document.getElementById('includeRules')?.checked ?? true,
      includeSnoozed: document.getElementById('includeSnoozed')?.checked ?? true,
      includeSettings: document.getElementById('includeSettings')?.checked ?? true,
      includeStatistics: document.getElementById('includeStatistics')?.checked ?? true,
      includeCollections: document.getElementById('includeCollections')?.checked ?? true
    };

    showNotification(t('dashboard_backup_exporting', format.toUpperCase()), 'info');

    const data = await sendMessage({ action: 'exportData', options });

    // Determine file extension and MIME type
    let fileExtension, mimeType, content;

    switch (format) {
    case 'csv':
      fileExtension = 'csv';
      mimeType = 'text/csv';
      content = data.csv;
      break;
    case 'markdown':
      fileExtension = 'md';
      mimeType = 'text/markdown';
      content = data.markdown;
      break;
    case 'json':
    default:
      fileExtension = 'json';
      mimeType = 'application/json';
      content = JSON.stringify(data, null, 2);
      break;
    }

    // Create download
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const filename = `tabmaster-export-${new Date().toISOString().split('T')[0]}.${fileExtension}`;

    await chrome.downloads.download({
      url: url,
      filename: filename,
      saveAs: true
    });

    // Show summary
    if (format === 'json') {
      const summary = [];
      if (data.session) {
        summary.push(tPlural('dashboard_backup_summaryTabs', data.session.tabs.length));
      }
      if (data.extensionData && data.extensionData.rules) {
        summary.push(tPlural('dashboard_backup_summaryRules', data.extensionData.rules.length));
      }
      if (data.extensionData && data.extensionData.snoozedTabs) {
        summary.push(tPlural('dashboard_backup_summarySnoozed', data.extensionData.snoozedTabs.length));
      }
      const { collections, tasks } = countCollectionsAndTasks(data.extensionData);
      if (collections) summary.push(tPlural('dashboard_backup_summaryCollections', collections));
      if (tasks) summary.push(tPlural('dashboard_backup_summaryTasks', tasks));
      showNotification(t('dashboard_backup_exportedSummary', summary.join(', ')), 'success');
    } else {
      showNotification(t('dashboard_backup_exportedFormat', format.toUpperCase()), 'success');
    }

  } catch (error) {
    console.error('Failed to export data:', error);
    showNotification(t('dashboard_backup_exportFailed', error.message || t('common_unknownError')), 'error');
  }
}

/** Counts what a backup holds. Most tasks are stored in it with their collection */
function countCollectionsAndTasks({ collections = [], tasks = [] } = {}) {
  return {
    collections: collections.length,
    tasks: collections.reduce((count, collection) => count + (collection.tasks?.length ?? 0), tasks.length)
  };
}

// Handle file selection for import
async function handleFileSelect(file) {
  try {
    // Validate file type
    if (!file.name.endsWith('.json')) {
      showNotification(t('dashboard_backup_selectJsonFile'), 'error');
      return;
    }

    // Check file size (10MB limit)
    const maxSize = 10 * 1024 * 1024;
    if (file.size > maxSize) {
      showNotification(t('dashboard_backup_fileTooLarge'), 'error');
      return;
    }

    // Read and parse file
    const text = await file.text();
    const data = JSON.parse(text);

    // Validate structure
    if (!data.format || !data.session) {
      showNotification(t('dashboard_backup_invalidFile'), 'error');
      return;
    }

    importedData = data;

    // Display file info
    document.getElementById('fileName').textContent = file.name;
    document.getElementById('fileSize').textContent = t('dashboard_backup_fileSizeKB', (file.size / 1024).toFixed(1));
    document.getElementById('fileFormat').textContent = data.format || t('dashboard_backup_formatUnknown');
    document.getElementById('fileInfo').style.display = 'block';

    // Display preview
    const summaryList = document.getElementById('importSummaryList');
    summaryList.innerHTML = '';

    // Count importable tabs (excluding restricted URLs)
    let importableTabCount = 0;
    let restrictedTabCount = 0;

    if (data.session && data.session.tabs) {
      data.session.tabs.forEach(tab => {
        if (tab.url && (
          tab.url.startsWith('chrome://') ||
          tab.url.startsWith('edge://') ||
          tab.url.startsWith('about:') ||
          tab.url.startsWith('chrome-extension://')
        )) {
          restrictedTabCount++;
        } else {
          importableTabCount++;
        }
      });
    }

    if (data.session) {
      const items = [];

      // Show importable tabs count with restricted note if needed
      if (data.session.tabs) {
        let tabInfo = tPlural('dashboard_backup_previewTabs', importableTabCount);
        if (data.session.windows && data.session.windows.length > 1) {
          tabInfo = t('dashboard_backup_previewTabsInWindows', [
            tabInfo,
            tPlural('dashboard_backup_previewWindowCount', data.session.windows.length)
          ]);
        }
        if (restrictedTabCount > 0) {
          tabInfo = t('dashboard_backup_previewRestricted', [tabInfo, String(restrictedTabCount)]);
        }
        items.push(tabInfo);
      }

      if (data.session.groups) items.push(tPlural('dashboard_backup_previewGroups', data.session.groups.length));
      if (data.extensionData) {
        if (data.extensionData.rules) items.push(tPlural('dashboard_backup_previewRules', data.extensionData.rules.length));
        if (data.extensionData.snoozedTabs) items.push(tPlural('dashboard_backup_previewSnoozed', data.extensionData.snoozedTabs.length));
        const { collections, tasks } = countCollectionsAndTasks(data.extensionData);
        if (collections) items.push(tPlural('dashboard_backup_summaryCollections', collections));
        if (tasks) items.push(tPlural('dashboard_backup_summaryTasks', tasks));
      }

      items.forEach(item => {
        const li = document.createElement('li');
        li.textContent = item;
        summaryList.appendChild(li);
      });
    }

    document.getElementById('importPreview').style.display = 'block';
    document.getElementById('importOptions').style.display = 'block';

    // Update warning based on importable tabs only
    const warning = document.getElementById('importWarning');
    if (importableTabCount > 50) {
      warning.textContent = tPlural('dashboard_backup_warnManyTabs', importableTabCount);
      warning.style.display = 'block';
    } else if (importableTabCount > 0) {
      warning.textContent = tPlural('dashboard_backup_warnOpenTabs', importableTabCount);
      warning.style.display = 'block';
    } else if (importableTabCount === 0 && restrictedTabCount > 0) {
      warning.textContent = tPlural('dashboard_backup_warnAllRestricted', restrictedTabCount);
      warning.className = 'import-warning error';
      warning.style.display = 'block';
    } else {
      warning.style.display = 'none';
    }

    // Enable import button
    document.getElementById('confirmImport').disabled = false;

  } catch (error) {
    console.error('Failed to process file:', error);
    showNotification(t('dashboard_backup_fileReadFailed', error.message), 'error');
  }
}

// Handle import
async function handleImport() {
  if (!importedData) {
    showNotification(t('dashboard_backup_noFileSelected'), 'error');
    return;
  }

  const confirmButton = document.getElementById('confirmImport');

  try {
    const options = {
      scope: document.querySelector('input[name="importScope"]:checked')?.value || 'new-windows',
      importGroups: document.getElementById('importGroups')?.checked ?? true,
      shouldImportRules: document.getElementById('importRules')?.checked ?? true,
      shouldImportSnoozed: document.getElementById('importSnoozed')?.checked ?? true,
      importSettings: document.getElementById('importSettings')?.checked ?? false,
      shouldImportCollections: document.getElementById('importCollections')?.checked ?? true
    };

    if (options.scope === 'replace-all') {
      const openTabs = (await chrome.tabs.query({})).filter(tab => !tab.incognito); // Private ones stay open
      if (!confirm(tPlural('dashboard_backup_confirmReplaceAll', openTabs.length))) return;
    }

    confirmButton.disabled = true; // A second click would open everything twice
    showNotification(t('dashboard_backup_importing'), 'info');

    const result = await chrome.runtime.sendMessage({
      action: 'importData',
      data: importedData,
      options
    });

    const imported = result.imported || {};
    const failedTabs = result.failed?.tabs || 0;
    const summary = [];
    if (imported.windows) summary.push(tPlural('dashboard_backup_summaryWindows', imported.windows));
    if (imported.tabs) summary.push(tPlural('dashboard_backup_summaryTabs', imported.tabs));
    if (imported.groups) summary.push(tPlural('dashboard_backup_summaryGroups', imported.groups));
    if (imported.rules) summary.push(tPlural('dashboard_backup_summaryRules', imported.rules));
    if (result.rulesSwitchedOff) summary.push(tPlural('dashboard_backup_summarySwitchedOff', result.rulesSwitchedOff));
    if (imported.snoozed) summary.push(tPlural('dashboard_backup_summarySnoozed', imported.snoozed));
    if (imported.collections) summary.push(tPlural('dashboard_backup_summaryCollections', imported.collections));
    if (imported.tasks) summary.push(tPlural('dashboard_backup_summaryTasks', imported.tasks));

    if (result.success && result.errors.length > 0 && summary.length > 0) {
      showNotification(t('dashboard_backup_importIncomplete', [summary.join(', '), result.errors.join('; ')]), 'error');
      resetImport();
    } else if (result.success && result.errors.length === 0) {
      if (summary.length > 0) {
        showNotification(t('dashboard_backup_importSuccess', summary.join(', ')), 'success');
      } else {
        showNotification(t('dashboard_backup_importNoItems'), 'warning');
      }

      // Reset the import form
      resetImport();
    } else if (failedTabs > 0 && summary.length > 0) {
      showNotification(tPlural('dashboard_backup_importPartial', failedTabs, [summary.join(', ')]), 'error');
      console.error('Import incomplete:', result.errors);
      resetImport();
    } else {
      showNotification(t('dashboard_backup_importFailed', result.error || result.errors?.[0] || t('common_unknownError')), 'error');
      confirmButton.disabled = false;
    }

  } catch (error) {
    console.error('Failed to import data:', error);
    showNotification(t('dashboard_backup_importFailed', error.message), 'error');
    confirmButton.disabled = false;
  }
}

// Reset import form
function resetImport() {
  importedData = null;
  document.getElementById('fileInfo').style.display = 'none';
  document.getElementById('importPreview').style.display = 'none';
  document.getElementById('importOptions').style.display = 'none';
  document.getElementById('confirmImport').disabled = true;
  document.getElementById('importFile').value = '';
  document.getElementById('importWarning').style.display = 'none';
}

// ============================================================================
// Scheduled Backups (Phase 8.4)
// ============================================================================

function _initScheduledBackups() {
  loadBackupConfiguration();
  loadBackupHistory();

  // Backup toggle
  const toggleBackups = document.getElementById('toggleBackups');
  if (toggleBackups) {
    toggleBackups.addEventListener('change', handleToggleBackups);
  }

  // Frequency selector
  const frequencySelect = document.getElementById('backupFrequency');
  if (frequencySelect) {
    frequencySelect.addEventListener('change', handleFrequencyChange);
  }

  // Time selector
  const timeInput = document.getElementById('backupTime');
  if (timeInput) {
    timeInput.addEventListener('change', handleTimeChange);
  }

  document.getElementById('backupHistoryList')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action="show"]');
    if (button) showBackupInFolder(Number(button.closest('.backup-item').dataset.timestamp));
  });

  // Backups run in the background, and one that Chrome asks about can end much later
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.scheduled_export_config) loadBackupConfiguration();
    if (changes.backup_history) loadBackupHistory();
  });
}

async function loadBackupConfiguration() {
  try {
    const response = await sendMessage({
      action: 'getScheduledExportConfig'
    });

    const config = response?.config || { enabled: false, frequency: 'daily', retention: 7 };

    // Update UI
    const toggleBackups = document.getElementById('toggleBackups');
    if (toggleBackups) {
      toggleBackups.checked = config.enabled;
    }

    const frequencySelect = document.getElementById('backupFrequency');
    if (frequencySelect) {
      frequencySelect.value = config.frequency;
    }

    const timeInput = document.getElementById('backupTime');
    if (timeInput) {
      if (config.time) {
        timeInput.value = config.time;
      } else {
        // Set to current time as default
        const now = new Date();
        const hours = String(now.getHours()).padStart(2, '0');
        const minutes = String(now.getMinutes()).padStart(2, '0');
        timeInput.value = `${hours}:${minutes}`;
      }
    }

    updateBackupTimeInput();
    updateBackupStatus(config);

  } catch (error) {
    console.error('Failed to load backup configuration:', error);
  }
}

// Saving a backup takes a moment. If it takes longer, Chrome is asking the user where to save it
const ASKING_AFTER_MS = 3000;

function updateBackupStatus(config) {
  const nextBackupText = document.getElementById('nextBackupTime');
  if (!nextBackupText) return;

  const pendingFor = config.pendingBackup && Date.now() - config.pendingBackup.timestamp;
  const isAsking = pendingFor >= ASKING_AFTER_MS;
  nextBackupText.classList.toggle('backup-failed', Boolean(isAsking || (config.enabled && config.lastError)));

  if (isAsking) {
    nextBackupText.textContent = t('dashboard_backup_waiting');
    return;
  }
  if (config.pendingBackup) setTimeout(loadBackupConfiguration, ASKING_AFTER_MS - pendingFor);

  if (!config.enabled) {
    nextBackupText.textContent = '';
    return;
  }

  if (config.lastError) {
    nextBackupText.textContent = t('dashboard_backup_lastFailed', config.lastError);
    return;
  }

  const minutes = Math.floor((config.nextRun - Date.now()) / (1000 * 60));
  if (minutes >= 60) {
    nextBackupText.textContent = t('dashboard_backup_nextInHM', [String(Math.floor(minutes / 60)), String(minutes % 60)]);
  } else if (minutes > 0) {
    nextBackupText.textContent = t('dashboard_backup_nextInM', String(minutes));
  } else {
    nextBackupText.textContent = t('dashboard_backup_nextSoon');
  }
}

// Hourly backups have no time of day
function updateBackupTimeInput() {
  const timeInput = document.getElementById('backupTime');
  const frequencySelect = document.getElementById('backupFrequency');
  if (timeInput) timeInput.disabled = frequencySelect?.value === 'hourly';
}

async function handleToggleBackups(event) {
  const enabled = event.target.checked;

  try {
    const frequencySelect = document.getElementById('backupFrequency');
    const timeInput = document.getElementById('backupTime');

    const config = {
      enabled,
      frequency: frequencySelect?.value || 'daily',
      time: timeInput?.value || null,
      retention: 5 // Fixed at 5 backups
    };

    if (enabled) {
      await sendMessage({ action: 'enableScheduledExports', config });

      // Trigger immediate first backup
      const backupResult = await chrome.runtime.sendMessage({
        action: 'triggerManualBackup'
      });

      if (backupResult.success) {
        showNotification(t('dashboard_backup_enabledFirstBackup'), 'success');
      } else if (backupResult.waiting) {
        showNotification(t('dashboard_backup_enabledWaiting'), 'info');
      } else {
        showNotification(t('dashboard_backup_enabledFirstFailed', backupResult.error || t('common_unknownError')), 'error');
      }
    } else {
      await sendMessage({
        action: 'disableScheduledExports'
      });
      showNotification(t('dashboard_backup_disabled'), 'success');
    }

    await loadBackupConfiguration();

  } catch (error) {
    console.error('Failed to toggle backups:', error);
    showNotification(t('dashboard_backup_updateSettingsFailed'), 'error');
    event.target.checked = !enabled;
  }
}

async function handleFrequencyChange() {
  updateBackupTimeInput();

  const toggleBackups = document.getElementById('toggleBackups');
  if (!toggleBackups || !toggleBackups.checked) return;
  await saveBackupConfiguration();
}

async function handleTimeChange() {
  const toggleBackups = document.getElementById('toggleBackups');
  if (!toggleBackups || !toggleBackups.checked) return;

  if (await saveBackupConfiguration()) {
    showNotification(t('dashboard_backup_scheduleUpdated'), 'success');
  }
}

async function saveBackupConfiguration() {
  try {
    const toggleBackups = document.getElementById('toggleBackups');
    const frequencySelect = document.getElementById('backupFrequency');
    const timeInput = document.getElementById('backupTime');

    const config = {
      enabled: toggleBackups?.checked || false,
      frequency: frequencySelect?.value || 'daily',
      time: timeInput?.value || null,
      retention: 5 // Fixed at 5 backups
    };

    await sendMessage({ action: 'enableScheduledExports', config });

    // Reload configuration to show the new next backup time
    await loadBackupConfiguration();
    return true;

  } catch (error) {
    console.error('Failed to save backup configuration:', error);
    showNotification(t('dashboard_backup_saveSettingsFailed'), 'error');
    return false;
  }
}

let shownBackups = [];

async function loadBackupHistory() {
  try {
    const response = await sendMessage({
      action: 'getBackupHistory'
    });

    shownBackups = response.backups || [];
    renderBackupHistory(shownBackups);
  } catch (error) {
    console.error('Failed to load backup history:', error);
  }
}

function renderBackupHistory(backups) {
  const historyContainer = document.getElementById('backupHistoryList');

  if (!historyContainer) return;

  if (backups.length === 0) {
    historyContainer.innerHTML = `
      <div class="empty-state">
        <p>${t('dashboard_backup_noBackups')}</p>
        <p class="empty-state-hint">${t('dashboard_backup_noBackupsHint')}</p>
      </div>
    `;
    return;
  }

  // Sort backups by timestamp (newest first) and limit to 3
  const sortedBackups = [...backups].sort((a, b) => b.timestamp - a.timestamp).slice(0, 3);

  // Render backups without grouping (just showing last 3)
  historyContainer.innerHTML = renderBackupGroup(sortedBackups);
}

function renderBackupGroup(backups) {
  return backups.map(backup => {
    const date = new Date(backup.timestamp);
    const dateString = date.toLocaleString();
    const sizeInMB = (backup.size / (1024 * 1024)).toFixed(1);
    const badge = backup.automatic
      ? `<span class="backup-badge auto">${t('dashboard_backup_badgeAuto')}</span>`
      : `<span class="backup-badge manual">${t('dashboard_backup_badgeManual')}</span>`;
    const details = t('dashboard_backup_itemDetails', [
      dateString,
      tPlural('dashboard_backup_summaryTabs', backup.tabCount),
      tPlural('dashboard_backup_summaryWindows', backup.windowCount),
      sizeInMB
    ]);

    return `
      <div class="backup-item" data-timestamp="${escapeHtml(backup.timestamp)}">
        <div class="backup-info">
          <div class="backup-header">
            <div class="backup-name">${escapeHtml(backup.filename)}</div>
            ${badge}
          </div>
          <div class="backup-details">
            ${escapeHtml(details)}
          </div>
        </div>
        <div class="backup-actions">
          <button class="btn-action btn-show" data-action="show" title="${t('dashboard_backup_showFileTitle')}">
            ${t('dashboard_backup_showFile')}
          </button>
        </div>
      </div>
    `;
  }).join('');
}

async function showBackupInFolder(timestamp) {
  const backup = shownBackups.find(candidate => candidate.timestamp === timestamp);
  try {
    const { inHistory } = await sendMessage({ action: 'validateBackup', backup });
    if (!inHistory) throw new Error('Not in the download list any more');
    await chrome.downloads.show(backup.downloadId);
  } catch (error) {
    try {
      await chrome.downloads.showDefaultFolder();
      showNotification(t('dashboard_backup_fileMoved'), 'info');
    } catch (e) {
      showNotification(t('dashboard_backup_openFolderFailed'), 'error');
    }
  }
}

// Export for dashboard.js
window.initializeExportImport = function() {
  _initExportImport();
  _initScheduledBackups();
};
/**
 * Tests for ScheduledExportService
 * Phase 8.4: Automatic Backup System
 *
 * Stored settings and history. When backups run is covered in scheduled-backups.test.js.
 */

import { jest } from '@jest/globals';
import * as ScheduledExportService from '../../services/execution/ScheduledExportService.js';
import { chromeMock, resetChromeMocks } from '../utils/chrome-mock.js';

// Use shared chrome mock
global.chrome = chromeMock;

describe('ScheduledExportService', () => {
  beforeEach(() => {
    // Reset all mocks using shared utility
    resetChromeMocks();

    // Default storage responses
    chrome.storage.local.get.mockResolvedValue({});
    chrome.storage.local.set.mockResolvedValue();
  });

  describe('getScheduledExportConfig', () => {
    it('should return default config when no config exists', async () => {
      chrome.storage.local.get.mockResolvedValue({});

      const config = await ScheduledExportService.getScheduledExportConfig();

      expect(config).toEqual({
        enabled: false,
        frequency: 'daily',
        retention: 5,
        time: null,
        lastRun: null,
        nextRun: null,
        lastError: null,
        pendingBackup: null
      });
    });

    it('should return stored config when it exists', async () => {
      const storedConfig = {
        enabled: true,
        frequency: 'hourly',
        retention: 10,
        lastRun: Date.now()
      };

      chrome.storage.local.get.mockResolvedValue({
        scheduled_export_config: storedConfig
      });

      const config = await ScheduledExportService.getScheduledExportConfig();

      expect(config).toMatchObject(storedConfig);
    });
  });

  describe('getBackupHistory', () => {
    it('should return empty array when no history exists', async () => {
      chrome.storage.local.get.mockResolvedValue({});

      const history = await ScheduledExportService.getBackupHistory();

      expect(history).toEqual([]);
    });

    it('should return stored backup history', async () => {
      const backups = [
        {
          downloadId: 1,
          timestamp: Date.now(),
          filename: 'backup1.json',
          size: 1024,
          tabCount: 10,
          windowCount: 1,
          automatic: true
        }
      ];

      chrome.storage.local.get.mockResolvedValue({
        backup_history: backups
      });

      const history = await ScheduledExportService.getBackupHistory();

      expect(history).toEqual(backups);
    });
  });

  describe('deleteBackup', () => {
    it('should remove backup from tracking without deleting file', async () => {
      const backups = [
        { downloadId: 1, filename: 'backup1.json' },
        { downloadId: 2, filename: 'backup2.json' }
      ];

      chrome.storage.local.get.mockResolvedValue({
        backup_history: backups
      });

      await ScheduledExportService.deleteBackup(1, false);

      expect(chrome.storage.local.set).toHaveBeenCalledWith({
        backup_history: [{ downloadId: 2, filename: 'backup2.json' }]
      });

      expect(chrome.downloads.removeFile).not.toHaveBeenCalled();
    });

    it('should remove backup and delete file when deleteFile is true', async () => {
      const backups = [
        { downloadId: 1, filename: 'backup1.json' }
      ];

      chrome.storage.local.get.mockResolvedValue({
        backup_history: backups
      });

      chrome.downloads.search.mockResolvedValue([
        { id: 1, filename: '/path/to/backup1.json', byExtensionId: chrome.runtime.id }
      ]);

      await ScheduledExportService.deleteBackup(1, true);

      expect(chrome.storage.local.set).toHaveBeenCalledWith({
        backup_history: []
      });

      expect(chrome.downloads.removeFile).toHaveBeenCalledWith(1);
      expect(chrome.downloads.erase).toHaveBeenCalledWith({ id: 1 });
    });
  });

  describe('validateBackup', () => {
    it('should return exists: false when download not found', async () => {
      chrome.downloads.search.mockResolvedValue([]);

      const result = await ScheduledExportService.validateBackup({
        downloadId: 1
      });

      expect(result).toEqual({
        exists: false,
        inHistory: false
      });
    });

    it('should return exists: true when download found and file exists', async () => {
      chrome.downloads.search.mockResolvedValue([
        {
          id: 1,
          filename: '/path/to/backup.json',
          byExtensionId: chrome.runtime.id,
          fileSize: 1024,
          state: 'complete',
          exists: true
        }
      ]);

      const result = await ScheduledExportService.validateBackup({
        downloadId: 1,
        filename: 'backup.json'
      });

      expect(result).toEqual({
        exists: true,
        inHistory: true,
        path: '/path/to/backup.json',
        fileSize: 1024,
        state: 'complete'
      });
    });
  });
});

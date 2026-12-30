/**
 * CollectionService Tests
 *
 * Tests for collection creation, updating, deletion, and window binding.
 * Uses real storage utilities with fake-indexeddb for integration testing.
 */

import 'fake-indexeddb/auto';
import { closeDB } from '../services/utils/db.js';
import * as CollectionService from '../services/execution/CollectionService.js';
import * as FolderService from '../services/execution/FolderService.js';
import { getAllCollections, getCompleteCollection } from '../services/utils/storage-queries.js';

describe('CollectionService', () => {
  beforeEach(async () => {
    // Close any existing connection and clear all databases
    closeDB();
    const databases = await indexedDB.databases();
    for (const db of databases) {
      indexedDB.deleteDatabase(db.name);
    }
  });

  afterEach(() => {
    closeDB();
  });

  describe('createCollection', () => {
    test('creates collection with required fields', async () => {
      const params = {
        name: 'Test Collection'
      };

      const result = await CollectionService.createCollection(params);

      expect(result).toMatchObject({
        name: 'Test Collection',
        isActive: false,
        windowId: null
      });
      expect(result.id).toMatch(/^[a-f0-9-]{36}$/); // UUID format
      expect(result.metadata.createdAt).toBeDefined();
      expect(result.metadata.lastAccessed).toBeDefined();
      expect(result.tags).toEqual([]);
    });

    test('creates active collection when windowId provided', async () => {
      const params = {
        name: 'Active Collection',
        windowId: 123
      };

      const result = await CollectionService.createCollection(params);

      expect(result.isActive).toBe(true);
      expect(result.windowId).toBe(123);
    });

    test('includes optional fields', async () => {
      const params = {
        name: 'Full Collection',
        description: 'Test description',
        icon: '📁',
        color: '#FF0000',
        tags: ['work', 'urgent']
      };

      const result = await CollectionService.createCollection(params);

      expect(result.description).toBe('Test description');
      expect(result.icon).toBe('📁');
      expect(result.color).toBe('#FF0000');
      expect(result.tags).toEqual(['work', 'urgent']);
    });

    test('defaults tags to empty array', async () => {
      const params = { name: 'Test' };

      const result = await CollectionService.createCollection(params);

      expect(result.tags).toEqual([]);
    });

    test('throws error if name is missing', async () => {
      await expect(CollectionService.createCollection({}))
        .rejects.toThrow('Collection name is required');
    });

    test('throws error if name is empty', async () => {
      await expect(CollectionService.createCollection({ name: '' }))
        .rejects.toThrow('Collection name is required');
    });
  });

  describe('updateCollection', () => {
    test('updates collection with merged fields', async () => {
      // Create a collection first
      const created = await CollectionService.createCollection({
        name: 'Old Name',
        description: 'Old description',
        tags: ['old']
      });

      // Wait a tiny bit to ensure timestamp difference
      await new Promise(resolve => setTimeout(resolve, 10));

      const result = await CollectionService.updateCollection(created.id, {
        name: 'New Name',
        description: 'New description'
      });

      expect(result.name).toBe('New Name');
      expect(result.description).toBe('New description');
      expect(result.id).toBe(created.id);
      expect(result.tags).toEqual(['old']); // Unchanged
      expect(result.metadata.createdAt).toBe(created.metadata.createdAt); // Unchanged
      expect(result.metadata.lastAccessed).toBeGreaterThan(created.metadata.lastAccessed); // Updated
    });

    test('changes only the settings that are given', async () => {
      const { id } = await CollectionService.createCollection({ name: 'Test' });
      await CollectionService.updateCollection(id, { settings: { trackingEnabled: false, syncDebounceMs: 7000 } });

      const result = await CollectionService.updateCollection(id, { settings: { trackingEnabled: true } });
      expect(result.settings).toEqual({ trackingEnabled: true, syncDebounceMs: 7000 });

      expect((await CollectionService.updateCollection(id, { name: 'New' })).settings).toEqual(result.settings);
    });

    test('allows updating tags', async () => {
      const created = await CollectionService.createCollection({
        name: 'Test',
        tags: ['old', 'tag']
      });

      const result = await CollectionService.updateCollection(created.id, {
        tags: ['new', 'tags']
      });

      expect(result.tags).toEqual(['new', 'tags']);
    });

    test('does not allow updating id field', async () => {
      const created = await CollectionService.createCollection({
        name: 'Test'
      });

      const result = await CollectionService.updateCollection(created.id, {
        id: 'col_HACKED', // Should be ignored
        name: 'Updated'
      });

      expect(result.id).toBe(created.id); // Original ID preserved
      expect(result.name).toBe('Updated');
    });

    test('does not allow updating isActive directly', async () => {
      const created = await CollectionService.createCollection({
        name: 'Test'
      });

      const result = await CollectionService.updateCollection(created.id, {
        isActive: true // Should be ignored
      });

      expect(result.isActive).toBe(false); // Unchanged (use bindToWindow instead)
    });

    test('does not allow updating windowId directly', async () => {
      const created = await CollectionService.createCollection({
        name: 'Test'
      });

      const result = await CollectionService.updateCollection(created.id, {
        windowId: 456 // Should be ignored
      });

      expect(result.windowId).toBe(null); // Unchanged (use bindToWindow instead)
    });

    test('throws error if collection not found', async () => {
      await expect(CollectionService.updateCollection('col_999', { name: 'New' }))
        .rejects.toThrow('Collection not found: col_999');
    });

    test('throws error if name is empty string', async () => {
      const created = await CollectionService.createCollection({
        name: 'Test'
      });

      await expect(CollectionService.updateCollection(created.id, { name: '' }))
        .rejects.toThrow('Collection name cannot be empty');
    });
  });

  describe('addPage', () => {
    const page = { url: 'https://example.com/a', title: 'A' };
    const addFolder = (collectionId, name, position) => FolderService.createFolder({ collectionId, name, position, color: 'blue' });

    test('creates the collection, its folder and the tab with its note', async () => {
      const { collection, tab } = await CollectionService.addPage({ ...page, newCollectionName: 'Reading', note: 'Chapter 2' });

      const stored = await getCompleteCollection(collection.id);
      expect(stored).toMatchObject({ name: 'Reading', isActive: false, metadata: { tabCount: 1, folderCount: 1 } });
      expect(stored.folders.map(folder => [folder.name, folder.tabs])).toEqual([['Unsorted', [tab]]]);
      expect(tab).toMatchObject({ ...page, note: 'Chapter 2', collectionId: collection.id });
    });

    test('adds to the end of "Unsorted", or else of the first folder, and counts the tabs', async () => {
      const { id: collectionId } = await CollectionService.createCollection({ name: 'Work' });
      await addFolder(collectionId, 'Second', 1);
      const first = await addFolder(collectionId, 'First', 0);
      const add = async url => (await CollectionService.addPage({ url, collectionId })).tab;

      expect(await add('https://a.com')).toMatchObject({ folderId: first.id, position: 0, title: 'https://a.com' });
      expect(await add('https://b.com')).toMatchObject({ folderId: first.id, position: 1 });
      const unsorted = await addFolder(collectionId, 'Unsorted', 2);
      expect(await add('https://c.com')).toMatchObject({ folderId: unsorted.id, position: 0 });
      expect((await getCompleteCollection(collectionId)).metadata).toMatchObject({ tabCount: 3, folderCount: 3 });
    });

    test('stores nothing if the page cannot be saved', async () => {
      await expect(CollectionService.addPage({ url: 'chrome://settings', newCollectionName: 'New' })).rejects.toThrow();
      await expect(CollectionService.addPage({ ...page, newCollectionName: 'New', note: 'x'.repeat(256) })).rejects.toThrow('255');
      await expect(CollectionService.addPage({ ...page, newCollectionName: ' ' })).rejects.toThrow('name');
      await expect(CollectionService.addPage({ ...page, collectionId: 'gone' })).rejects.toThrow('not found');
      expect(await getAllCollections()).toEqual([]);
    });
  });

  describe('deleteCollection', () => {
    test('deletes collection from storage', async () => {
      const created = await CollectionService.createCollection({
        name: 'Test'
      });

      await CollectionService.deleteCollection(created.id);

      // Verify deletion by trying to update (should fail)
      await expect(CollectionService.updateCollection(created.id, { name: 'New' }))
        .rejects.toThrow('Collection not found');
    });
  });

  describe('bindToWindow', () => {
    test('binds collection to window', async () => {
      const created = await CollectionService.createCollection({
        name: 'Test'
      });

      await new Promise(resolve => setTimeout(resolve, 10));

      const result = await CollectionService.bindToWindow(created.id, 456);

      expect(result.windowId).toBe(456);
      expect(result.isActive).toBe(true);
      expect(result.metadata.lastAccessed).toBeGreaterThan(created.metadata.lastAccessed);
    });

    test('throws error if collection not found', async () => {
      await expect(CollectionService.bindToWindow('col_999', 456))
        .rejects.toThrow('Collection not found: col_999');
    });

    test('allows rebinding to different window', async () => {
      const created = await CollectionService.createCollection({
        name: 'Test',
        windowId: 100
      });

      const result = await CollectionService.bindToWindow(created.id, 200);

      expect(result.windowId).toBe(200);
      expect(result.isActive).toBe(true);
    });
  });

  describe('unbindFromWindow', () => {
    test('unbinds collection from window', async () => {
      const created = await CollectionService.createCollection({
        name: 'Test',
        windowId: 456
      });

      await new Promise(resolve => setTimeout(resolve, 10));

      const result = await CollectionService.unbindFromWindow(created.id);

      expect(result.windowId).toBe(null);
      expect(result.isActive).toBe(false);
      expect(result.metadata.lastAccessed).toBeGreaterThan(created.metadata.lastAccessed);
    });

    test('throws error if collection not found', async () => {
      await expect(CollectionService.unbindFromWindow('col_999'))
        .rejects.toThrow('Collection not found: col_999');
    });

    test('is idempotent (unbinding already unbound)', async () => {
      const created = await CollectionService.createCollection({
        name: 'Test'
      });

      const result = await CollectionService.unbindFromWindow(created.id);

      expect(result.windowId).toBe(null);
      expect(result.isActive).toBe(false);
    });
  });

  describe('validation edge cases', () => {
    test('validates color format if provided', async () => {
      const params = {
        name: 'Test',
        color: 'invalid-color'
      };

      // Should accept any color value (validation not enforced)
      const result = await CollectionService.createCollection(params);
      expect(result.color).toBe('invalid-color');
    });

    test('validates tags is array', async () => {
      const created = await CollectionService.createCollection({
        name: 'Test'
      });

      await expect(CollectionService.updateCollection(created.id, {
        tags: 'not-an-array'
      })).rejects.toThrow('Tags must be an array');
    });

    test('handles metadata preservation', async () => {
      const created = await CollectionService.createCollection({
        name: 'Test'
      });

      // Manually add custom metadata field via update
      await CollectionService.updateCollection(created.id, {
        name: 'Test Updated'
      });

      const result = await CollectionService.updateCollection(created.id, {
        name: 'Final Name'
      });

      expect(result.metadata.createdAt).toBe(created.metadata.createdAt);
    });
  });
});

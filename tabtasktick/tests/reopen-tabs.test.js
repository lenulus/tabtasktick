/**
 * What the buttons "Reopen" and "Reopen All" tell the user.
 */

import { jest } from '@jest/globals';
import { reopenTabs } from '../services/utils/reopenTabs.js';

let answer;

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  chrome.runtime.sendMessage = jest.fn(async () => answer);
  globalThis.confirm = jest.fn(() => true);
});
afterEach(() => {
  delete globalThis.confirm;
  jest.restoreAllMocks();
});

test('says how many are open again', async () => {
  answer = { reopened: [{ id: 'a', tabId: 1 }, { id: 'b', tabId: 2 }], failed: [] };
  expect(await reopenTabs(['a', 'b'])).toEqual({ reopened: answer.reopened, message: '2 tabs reopened', type: 'success' });
  expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ action: 'reopenClosedTabs', ids: ['a', 'b'] });
  expect(confirm).not.toHaveBeenCalled();
});

test('says why some could not be opened', async () => {
  answer = { reopened: [{ id: 'a', tabId: 1 }], failed: [{ id: 'b', error: 'Not allowed' }] };
  const { message, type } = await reopenTabs(['a', 'b']);
  expect([message, type]).toEqual([expect.stringContaining('Not allowed'), 'warning']);
});

test('reports an error of the background', async () => {
  answer = { error: 'No storage' };
  expect(await reopenTabs(['a'])).toEqual({ reopened: [], message: expect.stringContaining('No storage'), type: 'error' });
});

test('says nothing after a double click, or if there is nothing to open', async () => {
  answer = { reopened: [], failed: [] };
  expect(await reopenTabs(['a'])).toMatchObject({ reopened: [], message: null });
  chrome.runtime.sendMessage.mockClear();
  expect(await reopenTabs([])).toMatchObject({ reopened: [], message: null });
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
});

test('asks before it opens more than 20, and opens none if the user says no', async () => {
  const ids = Array.from({ length: 21 }, (_, n) => String(n));
  confirm.mockReturnValue(false);
  expect(await reopenTabs(ids)).toMatchObject({ reopened: [], message: null });
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
});

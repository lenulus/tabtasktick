/**
 * The extension relies on chrome.windows.onRemoved to notice closed windows
 */

import { test, expect } from './fixtures/extension.js';

test('chrome.windows.onRemoved event fires', async ({ serviceWorkerPage }) => {
  const { closed, reported } = await serviceWorkerPage.evaluate(async () => {
    const { id } = await chrome.windows.create({ url: 'about:blank', focused: false });
    const event = new Promise(resolve => {
      chrome.windows.onRemoved.addListener(function listener(windowId) {
        chrome.windows.onRemoved.removeListener(listener);
        resolve(windowId);
      });
    });
    await chrome.windows.remove(id);
    return { closed: id, reported: await event };
  });

  expect(reported).toBe(closed);
});

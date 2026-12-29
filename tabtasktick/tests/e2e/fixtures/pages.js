/**
 * Helpers for tests that use the pages of the extension
 */

import http from 'http';
import { expect } from './extension.js';

/** Sends a message to the background, which must not fail */
export async function send(page, message) {
  const response = await page.evaluate(m => chrome.runtime.sendMessage(m), message);
  expect(response?.error).toBeUndefined();
  return response;
}

/** Stops the background service worker, as Chrome does when it is idle. The next event starts it again */
export async function stopWorker(page, { beforeStop = async () => {} } = {}) {
  // Stopping it while Chrome is still installing the extension would leave it dead for good
  await send(page, { action: 'getRules' });
  await beforeStop();
  const session = await page.context().newCDPSession(page);
  await session.send('ServiceWorker.enable');
  await session.send('ServiceWorker.stopAllWorkers');
  await session.detach();
}

export async function openExtensionPage(context, extensionId, path) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/${path}`);
  return page;
}

export async function openDashboard(context, extensionId, view) {
  const page = await openExtensionPage(context, extensionId, 'dashboard/dashboard.html');
  await page.waitForLoadState('load');
  await page.click(`.nav-item[data-view="${view}"]`);
  return page;
}

/**
 * Starts a website whose pages have their path as title
 * @returns {Promise<{base: string, stop: Function}>} Its address
 */
export async function startWebsite() {
  const server = http.createServer((request, response) => {
    if (request.url === '/never-answers') return;
    response.setHeader('content-type', 'text/html');
    response.end(`<title>${request.url}</title>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    stop: () => {
      server.closeAllConnections();
      server.close();
    }
  };
}

/**
 * Playwright fixtures for Chrome extension testing
 *
 * Provides utilities to load and test the extension
 * in a real Chromium browser with actual Chrome APIs.
 *
 * Usage:
 * import { test, expect } from './fixtures/extension.js';
 *
 * test('my extension test', async ({ page, extensionId, serviceWorkerPage }) => {
 *   // page: A blank page to work with
 *   // extensionId: The loaded extension's ID
 *   // serviceWorkerPage: Access to the service worker context
 * });
 */

import { test as base, chromium, expect } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import os from 'os';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Extension path (3 levels up from tests/e2e/fixtures/)
const extensionPath = path.resolve(__dirname, '../../..');

/**
 * Starts a browser with the extension
 * @param {Object} [options]
 * @param {string} [options.userDataDir] - Profile of an earlier browser. Default: a new, empty one
 * @param {string[]} [options.args] - More arguments for Chrome
 * @param {string[]} [options.startPages] - Pages that Chrome is set to open at every start
 * @param {boolean} [options.keepOverview] - Do not close the overview, which opens after the installation
 */
export async function startBrowser({ userDataDir, args = [], startPages, keepOverview = false } = {}) {
  const isNew = !userDataDir;
  userDataDir ??= fs.mkdtempSync(path.join(os.tmpdir(), 'playwright-chrome-'));
  if (startPages) setStartPages(userDataDir, startPages);
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false, // Windows and focus only behave as for users with a real window
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      '--no-sandbox',
      '--disable-dev-shm-usage',
      ...args,
    ],
    ignoreDefaultArgs: startPages ? ['about:blank'] : [], // Otherwise Chrome opens that instead
    serviceWorkers: 'allow',
    viewport: { width: 1280, height: 720 },
    slowMo: Number(process.env.E2E_SLOW_MO) || 0, // Milliseconds per step, to watch a test
  });
  await waitForInstallation(context);
  if (isNew && !keepOverview) await closeOverview(context);
  return { context, userDataDir };
}

/** "On startup: Open a specific set of pages" in the settings of Chrome, which must not be running */
function setStartPages(userDataDir, urls) {
  const file = path.join(userDataDir, 'Default', 'Preferences');
  const preferences = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  preferences.session = { ...preferences.session, restore_on_startup: 4, startup_urls: urls };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(preferences));
}

/**
 * Right after its installation the extension tidies up the database, for example collections
 * whose window is gone. Data that a test stores before that would be tidied up as well.
 */
async function waitForInstallation(context) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${await getExtensionId(context)}/test-page.html`);
  await expect.poll(
    () => page.evaluate(() => chrome.runtime.sendMessage({ action: 'checkProgressiveSyncInit' })),
    { message: 'The extension has finished its installation', timeout: 15000 }
  ).toMatchObject({ initialized: true });
  await page.close();
}

/** The extension opens it once, after its installation. No test expects this tab */
async function closeOverview(context) {
  const isOverview = page => page.url().endsWith('/dashboard/dashboard.html');
  await expect.poll(() => context.pages().some(isOverview), { message: 'The overview has opened' }).toBe(true);
  await context.pages().find(isOverview).close();
}

/** The background of the extension, which is a service worker */
async function getServiceWorker(context) {
  return context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
}

export async function getExtensionId(context) {
  return (await getServiceWorker(context)).url().split('/')[2];
}

/** Ends the browser and deletes its profile */
export async function stopBrowser({ context, userDataDir }) {
  await context.close();
  try {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  } catch (error) {
    console.warn(`Failed to clean up temp directory ${userDataDir}:`, error);
  }
}

/**
 * Extended test with extension-specific fixtures
 */
export const test = base.extend({
  /**
   * The browser that runs at the moment, and the test file it was started for.
   * Playwright uses one worker for several files, so a fixture of the worker alone would
   * hand the data of one file on to the next.
   */
  browserOfFile: [async ({}, use) => {
    const current = { file: null, browser: null };
    await use(current);
    if (current.browser) await stopBrowser(current.browser);
  }, { scope: 'worker' }],

  /**
   * Browser context that all tests in a file share, and with it the profile and IndexedDB
   */
  sharedContext: async ({ browserOfFile }, use, testInfo) => {
    if (browserOfFile.file !== testInfo.file) {
      if (browserOfFile.browser) await stopBrowser(browserOfFile.browser);
      browserOfFile.browser = null;
      browserOfFile.browser = await startBrowser();
      browserOfFile.file = testInfo.file;
    }
    await use(browserOfFile.browser.context);
  },

  /**
   * Use sharedContext as the default context
   */
  context: async ({ sharedContext }, use) => {
    await use(sharedContext);
  },

  /**
   * Extension ID fixture
   * Automatically retrieves the loaded extension's ID
   */
  extensionId: async ({ sharedContext }, use) => {
    await use(await getExtensionId(sharedContext));
  },

  /**
   * Service Worker page fixture
   * Provides access to the extension's background service worker
   */
  serviceWorkerPage: async ({ sharedContext }, use) => {
    await use(await getServiceWorker(sharedContext));
  },

  /**
   * Page fixture
   * Provides a blank page for testing
   */
  page: async ({ sharedContext }, use) => {
    const page = await sharedContext.newPage();
    await use(page);
    await page.close();
  },

  /**
   * Test page fixture
   * Loads test-page.html from the extension for ES module imports
   */
  testPage: async ({ sharedContext, extensionId }, use) => {
    const page = await sharedContext.newPage();

    try {
      // Navigate to the extension's test page
      const url = `chrome-extension://${extensionId}/test-page.html`;
      await page.goto(url, { waitUntil: 'domcontentloaded' });

      await use(page);
    } catch (error) {
      console.error('testPage fixture error:', error);
      throw error;
    } finally {
      await page.close();
    }
  },
});

export { expect };

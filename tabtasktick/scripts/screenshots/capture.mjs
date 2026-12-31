#!/usr/bin/env node
/**
 * Makes the pictures for the Chrome Web Store: real screens of the extension with example tabs, and a
 * headline above each. 1280 x 800 pixels, as the store wants them.
 *
 * For each language it builds a temp copy of the extension with _locales/en/messages.json overwritten
 * by that language (Chrome resolves UI locale en-US → _locales/en, so whatever is in that dir renders),
 * launches a fresh persistent context, adds the example data, and takes all pictures.
 *
 * Usage:
 *   node scripts/screenshots/capture.mjs              # all languages
 *   node scripts/screenshots/capture.mjs --locale=en  # one language
 *
 * Output: screenshots/<locale>/0N-*.png
 *
 * NOTE: headful only (extensions require it). On Linux use xvfb-run.
 */

import { chromium } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs/promises';
import os from 'os';

import { LOCALES, getContent } from './fixtures.mjs';
import { seedIndexedDB, openTabs, addTemplateRules, runRules } from './seed.mjs';
import { getDemoTabs, serveWebsites } from './websites.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Extension root (3 levels up from scripts/screenshots/)
const EXT_ROOT = path.resolve(__dirname, '../../');
const OUT_ROOT = path.join(EXT_ROOT, 'screenshots');

const PICTURE = { width: 1280, height: 800 }; // What the store wants
const HEADLINE_HEIGHT = 112;
const DASHBOARD = { width: 1120, height: 602 }; // Shown larger than it is, so that its texts can be read in the store
const POPUP = { width: 426, height: 600 }; // Chrome shows no more of it than this
const TAB_COUNT = 120; // Without the pages of the extension. More than the 100 that the example rule allows
const SETTLE_MS = 700; // settle for fonts/animation before each screenshot

// Dirs to exclude when copying the extension into a temp build.
const EXCLUDE_DIRS = new Set([
  'node_modules', '.git', 'test-results', 'playwright-report',
  'screenshots', 'tests', 'docs', 'coverage', '.github',
]);
const EXCLUDE_LOCALE_DIR = 'en_XA';

function parseArgs() {
  const args = process.argv.slice(2);
  let locale = null;
  for (const a of args) {
    if (a.startsWith('--locale=')) locale = a.slice('--locale='.length);
  }
  return { locale };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Builds a temp copy of the extension with _locales/en overwritten by the
 * target locale's messages. Returns the temp build path.
 */
async function buildLocalizedCopy(locale) {
  const dst = await fs.mkdtemp(path.join(os.tmpdir(), `ttt-ext-${locale}-`));

  await fs.cp(EXT_ROOT, dst, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(EXT_ROOT, src);
      if (rel === '') return true;
      const top = rel.split(path.sep)[0];
      if (EXCLUDE_DIRS.has(top)) return false;
      // Exclude the pseudo-locale dir
      if (rel.split(path.sep).join('/') === `_locales/${EXCLUDE_LOCALE_DIR}`) return false;
      return true;
    },
  });

  // Overwrite _locales/en/messages.json with the target locale's messages.
  const srcMsgs = path.join(EXT_ROOT, '_locales', locale, 'messages.json');
  const dstMsgs = path.join(dst, '_locales', 'en', 'messages.json');
  await fs.copyFile(srcMsgs, dstMsgs);

  return dst;
}

async function getServiceWorker(ctx) {
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  // Ensure it's the extension SW
  const started = Date.now();
  while (!sw.url().startsWith('chrome-extension://')) {
    if (Date.now() - started > 15000) throw new Error('No extension service worker appeared');
    sw = await ctx.waitForEvent('serviceworker');
  }
  return sw;
}

/** Verify a PNG is exactly the expected size by parsing its IHDR chunk. */
async function pngSize(file) {
  const buf = await fs.readFile(file);
  // PNG signature is 8 bytes; IHDR width/height are big-endian uint32 at 16/20.
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return { width, height, bytes: buf.length };
}

// ---------------------------------------------------------------------------
// The pictures
// ---------------------------------------------------------------------------

class MissingTextsError extends Error {}

/**
 * Rarely, Chrome gives a page of the extension none of its texts, and the page shows their names, such as
 * "dashboard_nav_overview". It was seen in 4 of 140 runs, and the cause is not known.
 */
async function checkTexts(page) {
  const found = await page.evaluate(() => {
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const text = texts.currentNode.data.trim();
      if (/^[a-z][A-Za-z]*(_[A-Za-z0-9]+)+$/.test(text)) {
        return { text, locale: chrome.i18n.getMessage('@@ui_locale'), now: chrome.i18n.getMessage(text) };
      }
    }
    return null;
  });
  if (found) throw new MissingTextsError(`Chrome did not give the page its texts: ${JSON.stringify(found)}`);
}

/** Opens a page of the dashboard */
async function openDashboard({ ctx, extId }, view, { colorScheme = 'light', size = DASHBOARD, ready }) {
  const page = await ctx.newPage();
  await page.setViewportSize(size);
  await page.emulateMedia({ colorScheme });
  await page.goto(`chrome-extension://${extId}/dashboard/dashboard.html#${view}`);
  await page.locator(ready).first().waitFor({ timeout: 15000 });
  await checkTexts(page);
  return page;
}

/** Closes the page after taking the picture. @returns {Promise<Buffer>} */
async function shoot(page) {
  await page.mouse.move(0, 0); // Nothing is under the mouse
  await sleep(SETTLE_MS);
  await checkTexts(page);
  const image = await page.screenshot();
  await page.close();
  return image;
}

/**
 * In the order in which they are taken: each one changes what the next one finds. The store shows five,
 * in the order of their numbers. The others are there to choose from.
 */
const SHOTS = [
  {
    file: '01-tab-health.png',
    headline: 'health',
    async capture(run) {
      const page = await openDashboard(run, 'overview', { ready: '.health-card' });
      return [await shoot(page)];
    },
  },
  {
    file: '03-tab-limit.png',
    headline: 'tabLimit',
    async capture(run) {
      await addTemplateRules(run.seedPage, ['sample_2', 'close_meetings', 'limit_tabs', 'sample_3']);
      const page = await openDashboard(run, 'rules', { colorScheme: 'dark', ready: '.rule-card' });
      await page.locator('.rule-card').nth(2).locator('[data-action="edit"]').click();
      await page.locator('.tab-limit-result').filter({ hasText: /\d/ }).waitFor({ timeout: 15000 });
      await page.locator('#tabLimit').evaluate(element => element.scrollIntoView({ block: 'center' }));
      return [await shoot(page)];
    },
  },
  {
    file: '02-rules.png',
    headline: 'rules',
    async capture(run) {
      await runRules(run.seedPage, run.content);
      const page = await openDashboard(run, 'rules', { size: { width: 1280, height: 688 }, ready: '.rule-card' });
      return [await shoot(page)];
    },
  },
  {
    file: '04-closed-tabs.png',
    headline: 'closed',
    async capture(run) {
      const page = await openDashboard(run, 'closed', { ready: '.closed-group' });
      return [await shoot(page)];
    },
  },
  {
    file: '05-popup.png',
    headline: 'popup',
    async capture({ ctx, extId }) {
      const images = [];
      for (const colorScheme of ['light', 'dark']) {
        const page = await ctx.newPage();
        await page.setViewportSize(POPUP);
        await page.emulateMedia({ colorScheme });
        await page.goto(`chrome-extension://${extId}/popup/popup.html`);
        images.push(await shoot(page));
      }
      return images;
    },
  },
  {
    file: '06-tasks.png',
    headline: 'tasks',
    async capture(run) {
      const page = await openDashboard(run, 'tasks', { ready: '#tasksViewKanban' });
      await page.locator('#tasksViewKanban').click();
      await page.locator('#tasksKanbanContainer .kanban-board').first().waitFor({ timeout: 15000 });
      return [await shoot(page)];
    },
  },
  {
    file: '07-collection.png',
    headline: 'collections',
    async capture(run) {
      const page = await openDashboard(run, 'collections', { ready: '.collection-card' });
      await page.locator('.collection-card [data-action="view-details"]').first().click();
      // Notes only render when folders+tabs+non-empty notes exist.
      await page.locator('#collectionDetailsModal .detail-list-note').first().waitFor({ timeout: 15000 });
      // Wait for the transient "Loading collection details…" toast to clear.
      await page.locator('.notification').waitFor({ state: 'detached', timeout: 6000 }).catch(() => {});
      return [await shoot(page)];
    },
  },
  {
    file: '08-snooze.png',
    headline: 'snooze',
    async capture(run) {
      const page = await openDashboard(run, 'tabs', { ready: '.tab-checkbox' });
      for (const title of ['Launch plan', 'Budget', 'Press release, draft 2']) {
        await page.locator('.tab-card', { has: page.locator(`.tab-title:text-is("${title}")`) }).first().locator('.tab-checkbox').check();
      }
      await page.locator('#bulkToolbar:not([hidden]) [data-action="snooze"]').click();
      // The first choice (tomorrow, 9 AM) is selected
      await page.locator('.snooze-modal.show [data-preset-id="tomorrow"].selected').waitFor({ timeout: 15000 });
      return [await shoot(page)];
    },
  },
];

/** Puts the headline above one screen, or above the light and the dark popup */
async function compose(composer, headline, images) {
  const toUrl = image => `data:image/png;base64,${image.toString('base64')}`;
  await composer.setContent(`
    <style>
      * { box-sizing: border-box; margin: 0; }
      body { width: ${PICTURE.width}px; height: ${PICTURE.height}px; overflow: hidden; background: #e6e9f8;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; }
      h1 { height: ${HEADLINE_HEIGHT}px; display: flex; align-items: center; justify-content: center; padding: 0 40px;
        background: linear-gradient(135deg, #5a67d8 0%, #764ba2 100%); color: #fff; font-size: 40px; font-weight: 700; text-align: center; }
      .screen { display: block; width: 100%; }
      .popups { display: flex; justify-content: center; gap: 72px; padding-top: ${(PICTURE.height - HEADLINE_HEIGHT - POPUP.height) / 2}px; }
      .popups img { width: ${POPUP.width}px; border-radius: 12px; box-shadow: 0 12px 40px rgb(40 40 90 / 30%); }
    </style>
    <h1></h1>
    ${images.length === 1
    ? `<img class="screen" src="${toUrl(images[0])}">`
    : `<div class="popups">${images.map(image => `<img src="${toUrl(image)}">`).join('')}</div>`}
  `);
  await composer.locator('h1').evaluate((element, text) => {
    element.textContent = text;
    // Some languages need more space
    for (let size = 40; element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight; size--) {
      element.style.fontSize = `${size}px`;
    }
  }, headline);
  await composer.waitForFunction(() => [...document.images].every(image => image.complete));
  return composer.screenshot();
}

// ---------------------------------------------------------------------------
// Per-locale run
// ---------------------------------------------------------------------------

async function runLocale(locale, composer) {
  console.log(`\n=== Locale: ${locale} ===`);
  const build = await buildLocalizedCopy(locale);
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), `ttt-profile-${locale}-`));
  const outDir = path.join(OUT_ROOT, locale);
  await fs.mkdir(outDir, { recursive: true });

  const tabs = getDemoTabs(TAB_COUNT);
  const websites = await serveWebsites(tabs);
  let ctx;
  const results = [];
  try {
    ctx = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      args: [
        `--disable-extensions-except=${build}`,
        `--load-extension=${build}`,
        '--no-sandbox',
        '--disable-dev-shm-usage',
        `--lang=${locale.replace('_', '-')}`,
        '--window-size=1320,920', // larger than viewport so headful can't clamp
        ...websites.args,
      ],
      env: { ...process.env, LANGUAGE: locale }, // On Linux, Chrome then writes dates in this language
      serviceWorkers: 'allow',
      viewport: DASHBOARD,
      deviceScaleFactor: 2,
    });

    const sw = await getServiceWorker(ctx);
    const extId = sw.url().split('/')[2];
    const content = getContent(locale);

    const seedPage = await ctx.newPage();
    await seedPage.goto(`chrome-extension://${extId}/test-page.html`, { waitUntil: 'domcontentloaded' });
    await seedIndexedDB(seedPage, content);
    console.log(`  tabs: ${await openTabs({ page: seedPage, serviceWorker: sw, extId, tabs })}`);

    for (const shot of SHOTS) {
      const images = await shot.capture({ ctx, extId, seedPage, content });
      const outPath = path.join(outDir, shot.file);
      await fs.writeFile(outPath, await compose(composer, content.headlines[shot.headline], images));

      const size = await pngSize(outPath);
      const exact = size.width === PICTURE.width && size.height === PICTURE.height;
      console.log(
        `  ${exact ? '✓' : '✗'} ${shot.file}  ${size.width}×${size.height}  (${size.bytes} bytes)`
      );
      results.push({ file: shot.file, ...size, exact });
    }
  } finally {
    if (ctx) await ctx.close();
    websites.stop();
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm(build, { recursive: true, force: true }).catch(() => {});
  }
  return results;
}

async function main() {
  const { locale } = parseArgs();
  const locales = locale ? [locale] : LOCALES;
  if (locale && !LOCALES.includes(locale)) {
    throw new Error(`Unknown locale "${locale}". Valid: ${LOCALES.join(', ')}`);
  }

  await fs.mkdir(OUT_ROOT, { recursive: true });

  const summary = {};
  const browser = await chromium.launch();
  try {
    const composer = await browser.newPage({ viewport: PICTURE });
    for (const loc of locales) {
      try {
        summary[loc] = await runLocale(loc, composer);
      } catch (error) {
        if (!(error instanceof MissingTextsError)) throw error;
        console.log(`  ✗ ${error.message}. Starting this language again.`);
        summary[loc] = await runLocale(loc, composer);
      }
    }
  } finally {
    await browser.close();
  }

  // Final report
  console.log('\n=== Summary ===');
  let allOk = true;
  for (const [loc, shots] of Object.entries(summary)) {
    for (const s of shots) {
      if (!s.exact || s.bytes === 0) allOk = false;
      console.log(`  ${loc}/${s.file}: ${s.width}×${s.height} ${s.exact ? 'OK' : 'WRONG SIZE'}`);
    }
  }
  if (!allOk) {
    console.error('\nOne or more screenshots are wrong size or empty.');
    process.exit(1);
  }
  console.log('\nAll pictures are 1280×800.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

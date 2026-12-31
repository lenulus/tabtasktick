/**
 * Light and dark: the pages follow the computer, unless the user has chosen one in the settings
 */

import { test, expect } from './fixtures/extension.js';
import { send, openExtensionPage } from './fixtures/pages.js';

const PAGES = [
  'popup/popup.html',
  'sidepanel/panel.html',
  'dashboard/dashboard.html',
  'options/options.html',
  'lib/modals/task-modal.html',
  'lib/modals/note-modal.html?tabId=1&url=https://example.com/&title=Example', // Closes without a tab
  'lib/modals/collection-selector.html'
];

/** Whether the background and the text of a page are light or dark */
const getLook = page => page.evaluate(() => {
  const probe = document.body.appendChild(document.createElement('div'));
  probe.style.cssText = 'color: var(--text-primary); background-color: var(--bg-page)';
  const { color, backgroundColor } = window.getComputedStyle(probe);
  probe.remove();
  const isLight = value => value.match(/\d+/g).slice(0, 3).reduce((sum, part) => sum + Number(part), 0) > 382;
  if (isLight(color) === isLight(backgroundColor)) return `${color} on ${backgroundColor}`;
  return isLight(backgroundColor) ? 'light' : 'dark';
});

const choose = async (options, theme) => {
  await options.selectOption('#theme', theme);
  await expect.poll(async () => (await send(options, { action: 'getSettings' })).settings.theme).toBe(theme);
};

test.beforeEach(async ({ testPage }) => {
  await send(testPage, { action: 'resetToDefaults' });
});

for (const path of PAGES) {
  test(`${path} follows the computer, or what the user has chosen`, async ({ context, extensionId, testPage }) => {
    const page = await openExtensionPage(context, extensionId, path);
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      expect(await getLook(page)).toBe(colorScheme);
    }

    // The page is open while the user changes the setting
    await send(testPage, { action: 'updateSettings', settings: { theme: 'light' } });
    await expect.poll(() => getLook(page)).toBe('light');
    await page.emulateMedia({ colorScheme: 'light' });
    await send(testPage, { action: 'updateSettings', settings: { theme: 'dark' } });
    await expect.poll(() => getLook(page)).toBe('dark');
  });
}

test('The settings offer the choice, and a page has it before it shows anything', async ({ context, extensionId }) => {
  const options = await openExtensionPage(context, extensionId, 'options/options.html');
  await options.emulateMedia({ colorScheme: 'light' });
  await expect(options.locator('#theme')).toHaveValue('system');
  await choose(options, 'dark');
  await expect.poll(() => getLook(options)).toBe('dark');

  const popup = await context.newPage();
  await popup.emulateMedia({ colorScheme: 'light' });
  await popup.addInitScript(() => {
    // The body does not exist yet when the first script after the theme's runs
    new MutationObserver((changes, observer) => {
      if (!document.body) return;
      window.themeOfFirstPicture = document.documentElement.dataset.theme;
      observer.disconnect();
    }).observe(document, { childList: true, subtree: true });
  });
  await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
  expect(await popup.evaluate(() => window.themeOfFirstPicture)).toBe('dark');

  await options.reload();
  await expect(options.locator('#theme')).toHaveValue('dark');
  await choose(options, 'system');
  await expect.poll(() => getLook(options)).toBe('light');
  await expect.poll(() => getLook(popup)).toBe('light');
});

for (const [name, button] of [['Reset to Defaults', '#resetSettings'], ['Clear All Data', '#clearStorage']]) {
  test(`"${name}" goes back to the look of the computer`, async ({ context, extensionId, testPage }) => {
    await send(testPage, { action: 'updateSettings', settings: { theme: 'dark' } });
    const options = await openExtensionPage(context, extensionId, 'options/options.html');
    await options.emulateMedia({ colorScheme: 'light' });
    expect(await getLook(options)).toBe('dark');

    options.on('dialog', dialog => dialog.accept());
    await options.click('.nav-tab[data-tab="data"]');
    await options.click(button);
    await expect.poll(() => getLook(options)).toBe('light');
    expect(await options.evaluate(() => localStorage.getItem('theme'))).toBeNull();
  });
}

test('The charts on the overview change with the page', async ({ context, extensionId, testPage }) => {
  const dashboard = await openExtensionPage(context, extensionId, 'dashboard/dashboard.html');
  await dashboard.emulateMedia({ colorScheme: 'light' });
  const getChartColors = () => dashboard.evaluate(() => {
    const chart = window.Chart.getChart('activityChart');
    return chart && [chart.options.color, chart.options.scales.x.ticks.color, chart.options.scales.x.grid.color];
  });
  await expect.poll(getChartColors).toEqual(['rgb(102, 102, 102)', 'rgb(102, 102, 102)', 'rgb(224, 224, 224)']);

  const dark = ['rgb(165, 174, 188)', 'rgb(165, 174, 188)', 'rgb(59, 67, 80)'];
  await send(testPage, { action: 'updateSettings', settings: { theme: 'dark' } });
  await expect.poll(getChartColors).toEqual(dark);
  await send(testPage, { action: 'updateSettings', settings: { theme: 'system' } });
  await expect.poll(getChartColors).not.toEqual(dark);
  await dashboard.emulateMedia({ colorScheme: 'dark' }); // The computer changes in the evening
  await expect.poll(getChartColors).toEqual(dark);
});

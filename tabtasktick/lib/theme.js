/**
 * @file Light or dark: applies what the user has chosen in the settings (`settings.theme`)
 *
 * Every page loads this file in its <head>, as a script that is not a module, so that it runs before
 * anything is shown. Reading the settings takes longer than that. What was chosen is therefore also
 * kept in localStorage, which all pages of the extension share: without it, a page would be white for
 * a moment before it turns dark.
 *
 * Without a choice (or with "system") nothing has to be done here: the page follows the computer.
 * The colors are in components/theme.css.
 */
(() => {
  const STORAGE_KEY = 'theme';

  const show = theme => {
    const root = document.documentElement;
    const before = root.dataset.theme;
    const isChosen = theme === 'light' || theme === 'dark';
    if (isChosen) {
      root.dataset.theme = theme;
      localStorage.setItem(STORAGE_KEY, theme);
    } else {
      delete root.dataset.theme;
      localStorage.removeItem(STORAGE_KEY);
    }
    if (root.dataset.theme !== before) announce();
  };

  // For what is not drawn with CSS, such as charts
  const announce = () => document.dispatchEvent(new Event('themechange'));

  show(localStorage.getItem(STORAGE_KEY));

  chrome.storage.local.get('settings').then(({ settings }) => show(settings?.theme));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings) show(changes.settings.newValue?.theme);
  });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', announce);
})();

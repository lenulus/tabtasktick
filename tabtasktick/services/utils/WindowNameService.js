/**
 * @file WindowNameService - Names of windows
 *
 * Only names that the user has given are stored. The names of all other windows are made up from
 * what is open in them each time they are shown (`getDefaultWindowName`), so they are never outdated.
 *
 * Windows get new IDs when Chrome is restarted or a backup is restored. A name is therefore also
 * stored with the websites of its window (`getWindowSignature`), to find that window again.
 */

import { t } from './i18n.js';

const NAMES_KEY = 'windowNames';
const SIGNATURES_KEY = 'namedWindowSignatures';

/** Where versions up to 1.4.16 stored signatures: also with the names that they had made up themselves */
const OLD_SIGNATURES_KEY = 'windowSignatures';

const getHostname = url => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};

/** "Github Window" for github.com */
function getNameOfWebsite(hostname) {
  const [name] = hostname.replace('www.', '').split('.');
  return t('dashboard_tabs_smartWindowName', name.charAt(0).toUpperCase() + name.slice(1));
}

/**
 * What a window without a name is called: after the website that is open most often, or by its number
 * @param {Array} tabs - Tabs of the window
 * @param {number} number - Used if no website is open more than once
 * @returns {string}
 */
export function getDefaultWindowName(tabs, number) {
  const counts = new Map();
  for (const { url } of tabs.filter(tab => tab.url?.startsWith('http'))) {
    const hostname = getHostname(url).replace('www.', '');
    counts.set(hostname, (counts.get(hostname) ?? 0) + 1);
  }
  const [[hostname, count] = []] = [...counts].sort((a, b) => b[1] - a[1]);
  return count >= 2 ? getNameOfWebsite(hostname) : t('dashboard_tabs_defaultWindowName', String(number));
}

/** @returns {Promise<{names: Object, signatures: Object}>} Stored names by window ID, and by signature */
async function load() {
  const stored = await chrome.storage.local.get([NAMES_KEY, SIGNATURES_KEY, OLD_SIGNATURES_KEY]);
  const names = stored[NAMES_KEY] ?? {};
  const oldSignatures = stored[OLD_SIGNATURES_KEY];
  if (!oldSignatures) return { names, signatures: stored[SIGNATURES_KEY] ?? {} };

  // Leave out the names that were not given by the user, as far as they can be told apart
  const hostnames = Object.keys(oldSignatures).flatMap(signature => signature.split('|'));
  const madeUp = new Set(hostnames.map(getNameOfWebsite));
  const isByUser = ([, name]) =>
    !madeUp.has(name) && name !== t('dashboard_tabs_defaultWindowName', name.match(/\d+/)?.[0] ?? '');
  return {
    names: Object.fromEntries(Object.entries(names).filter(isByUser)),
    signatures: Object.fromEntries(Object.entries(oldSignatures).filter(isByUser))
  };
}

async function save({ names, signatures }) {
  await chrome.storage.local.set({ [NAMES_KEY]: names, [SIGNATURES_KEY]: signatures });
  await chrome.storage.local.remove(OLD_SIGNATURES_KEY);
}

/**
 * The names that the user has given to these windows
 * @param {Array} windows
 * @param {Array} tabs - Tabs of these windows, in their order
 * @returns {Promise<Object>} Map of windowId -> name, without the windows that have no name
 */
export async function getWindowNames(windows, tabs) {
  return findNames(windows, tabs, await load());
}

/**
 * Like getWindowNames, and stores by which websites these windows can be recognized from now on
 * @param {Array} windows - All open windows
 * @param {Array} tabs - All open tabs
 * @returns {Promise<Object>} Map of windowId -> name
 */
export async function refreshWindowNames(windows, tabs) {
  const stored = await load();
  const names = findNames(windows, tabs, stored);

  const given = new Set(Object.values(names));
  const signatures = Object.fromEntries(Object.entries(stored.signatures).filter(([, name]) => !given.has(name)));
  for (const { id, incognito } of windows) {
    const signature = getWindowSignature(tabs.filter(tab => tab.windowId === id));
    // Which websites are open in a private window must not be stored
    if (names[id] && signature && !incognito) signatures[signature] = names[id];
  }

  await save({ names, signatures });
  return names;
}

function findNames(windows, tabs, { names, signatures }) {
  const found = {};
  for (const { id } of windows) {
    if (names[id]) found[id] = names[id];
  }
  // A window that still has its ID is not the one that is looked for
  const taken = new Set(Object.values(found));
  for (const { id, incognito } of windows) {
    const name = signatures[getWindowSignature(tabs.filter(tab => tab.windowId === id))];
    if (found[id] || !name || taken.has(name) || incognito) continue;
    found[id] = name;
  }
  return found;
}

/**
 * Give names to windows, or take them away
 * @param {Object} updates - Map of windowId -> name (empty or null to remove it)
 * @param {Object} [newSignatures={}] - Map of signature -> name, for windows from a backup
 */
export async function updateWindowNames(updates, newSignatures = {}) {
  const { names, signatures } = await load();
  for (const [windowId, value] of Object.entries(updates)) {
    const name = value?.trim();
    const oldName = names[windowId];
    if (name === oldName) continue;

    if (name) names[windowId] = name;
    else delete names[windowId];
    // Otherwise the window would be recognized, and get its old name back
    for (const [signature, signatureName] of Object.entries(signatures)) {
      if (signatureName === oldName) delete signatures[signature];
    }
  }
  await save({ names, signatures: { ...signatures, ...newSignatures } });
}

/**
 * Create a signature from window tabs for identification.
 *
 * Window IDs are ephemeral (they change across browser restarts and after
 * session import), so names keyed by windowId alone would be lost. The
 * signature, derived from the hostnames of a window's pinned/top tabs, lets
 * a name be matched back to the same window after its ID changes.
 *
 * @param {Array} tabs - Array of tab objects with `url` and `pinned`
 * @returns {string} Window signature
 */
export function getWindowSignature(tabs) {
  const pinnedUrls = tabs
    .filter(t => t.pinned)
    .slice(0, 3)
    .map(tab => getHostname(tab.url))
    .filter(Boolean)
    .sort()
    .join('|');

  const topDomains = tabs
    .slice(0, 5)
    .map(tab => getHostname(tab.url))
    .filter(Boolean)
    .sort()
    .join('|');

  return pinnedUrls || topDomains;
}

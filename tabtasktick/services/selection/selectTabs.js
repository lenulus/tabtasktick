/**
 * @file selectTabs - Generalized tab selection and filtering service
 *
 * @description
 * The selectTabs service provides comprehensive tab selection capabilities through flexible
 * filter criteria. It serves as the central selection layer that converts user intent and
 * rule conditions into concrete tab arrays for execution services to act upon.
 *
 * The service supports 15+ filter types including window scope, grouping state, pinned status,
 * domain matching, URL patterns, age filtering, audio state, suspension state, and duplicate
 * detection. Filters can be combined arbitrarily to create complex selection queries like
 * "ungrouped tabs from github.com older than 7 days in the current window".
 *
 * Key features include URL normalization for duplicate detection (everything in an address counts,
 * unless it is known not to matter, like tracking parameters), domain
 * extraction with special protocol handling, and rule engine integration with support for
 * both legacy and modern rule formats.
 *
 * The service also provides tab statistics calculation (single-pass performance optimization),
 * pre-built filter combinations for common use cases, and multiple utility functions for
 * duplicate detection and URL comparison.
 *
 * @module services/selection/selectTabs
 *
 * @architecture
 * - Layer: Selection Service (Filtering/Analysis)
 * - Dependencies:
 *   - chrome.tabs API (read-only queries)
 *   - domain-categories.js (domain categorization for rules)
 *   - ruleConditions.js (what rule conditions mean)
 *   - selectDuplicates.js (which copies of a page to close)
 *   - TabTimeService and lastUse.js (when a tab was last in use)
 * - Used By: Rules engine, executeSnoozeOperations, dashboard bulk actions, popup filters
 * - Pattern: Filter Service - provides flexible querying with composition
 *
 * @example
 * // Select ungrouped tabs in current window
 * import { selectTabs } from './services/selection/selectTabs.js';
 *
 * const tabs = await selectTabs({
 *   currentWindow: true,
 *   grouped: false
 * });
 *
 * console.log(`Found ${tabs.length} ungrouped tabs`);
 *
 * @example
 * // Select old tabs from specific domains
 * const staleTabs = await selectTabs({
 *   domain: ['reddit.com', 'twitter.com'],
 *   minAge: 7 * 24 * 60 * 60 * 1000 // Not used for 7 days
 * });
 *
 * @example
 * // Find duplicate tabs
 * const duplicates = await selectTabs({
 *   duplicates: true,
 *   grouped: false
 * });
 */

import { getCategoriesForDomain } from '../../lib/domain-categories.js';
import { groupCopies, pickCopyToKeep, selectCopiesToClose } from './selectDuplicates.js';
import { extractDomain, extractDomainForGrouping } from '../utils/domainUtils.js';
import { getLastUse } from '../utils/lastUse.js';
import { addTabTimes } from '../execution/TabTimeService.js';
import { matchesConditions, usesSubject } from './ruleConditions.js';

/**
 * Selects tabs based on flexible filter criteria.
 *
 * This is the main tab selection function that combines Chrome's native tab.query with
 * additional post-filtering for criteria that Chrome doesn't support directly (domain matching,
 * age filtering, duplicate detection). The function applies filters in two phases:
 * 1. Native Chrome filtering via tabs.query (fast, leverages browser indexing)
 * 2. Post-processing filters (domain, age, duplicates) on the result set
 *
 * All filter parameters are optional and can be combined freely. For example, you can select
 * "ungrouped, audible tabs from reddit.com that are duplicates in the current window". Null
 * values mean "no filter" (include all), while false/true mean "exclude/include only".
 *
 * Returns standardized tab objects with consistent property structure regardless of which
 * filters were applied. Empty filters object selects all tabs.
 *
 * @param {Object} [filters={}] - Filter criteria (all optional, combinable)
 * @param {number} [filters.windowId] - Specific window ID to filter by
 * @param {boolean} [filters.currentWindow=false] - Use current window only
 * @param {boolean} [filters.grouped] - Grouped state: true = only grouped, false = only ungrouped, null = all
 * @param {boolean} [filters.pinned] - Pinned state: true = only pinned, false = only unpinned, null = all
 * @param {string|string[]} [filters.domain] - Domain(s) to match (supports subdomain matching)
 * @param {string|string[]} [filters.url] - URL pattern(s) to match (Chrome match patterns)
 * @param {number} [filters.maxAge] - Maximum time in milliseconds since the last use (see getLastUse)
 * @param {number} [filters.minAge] - Minimum time in milliseconds since the last use (see getLastUse)
 * @param {boolean} [filters.audible] - Audio state: true = playing sound, false = silent, null = all
 * @param {boolean} [filters.muted] - Muted state: true = muted, false = unmuted, null = all
 * @param {boolean} [filters.discarded] - Suspension state: true = suspended, false = active, null = all
 * @param {boolean} [filters.autoDiscardable] - Auto-discard eligibility: true = eligible, false = protected, null = all
 * @param {boolean} [filters.duplicates=false] - Duplicate filter: true = only tabs with duplicates
 * @param {string} [filters.status] - Loading status: 'loading' | 'complete'
 * @param {string} [filters.title] - Title substring to match (case-sensitive partial match)
 * @param {number[]} [filters.excludeIds=[]] - Tab IDs to exclude from results
 *
 * @returns {Promise<TabInfo[]>} Array of standardized tab objects
 *
 * @typedef {Object} TabInfo
 * @property {number} id - Chrome tab ID
 * @property {number} windowId - Chrome window ID
 * @property {string} url - Tab URL (empty string if unavailable)
 * @property {string} title - Tab title (empty string if unavailable)
 * @property {number} index - Tab index in window
 * @property {boolean} pinned - Whether tab is pinned
 * @property {number} groupId - Chrome group ID (-1 if ungrouped)
 * @property {number} lastAccessed - Last access timestamp in milliseconds
 *
 * @example
 * // Select all ungrouped tabs in current window
 * import { selectTabs } from './services/selection/selectTabs.js';
 *
 * const tabs = await selectTabs({
 *   currentWindow: true,
 *   grouped: false
 * });
 *
 * @example
 * // Select old Reddit and Twitter tabs
 * const staleTabs = await selectTabs({
 *   domain: ['reddit.com', 'twitter.com'],
 *   minAge: 7 * 24 * 60 * 60 * 1000 // Not used for 7 days
 * });
 *
 * @example
 * // Find audible duplicate tabs
 * const noisyDuplicates = await selectTabs({
 *   audible: true,
 *   duplicates: true
 * });
 *
 * @example
 * // Select suspended tabs excluding specific IDs
 * const suspended = await selectTabs({
 *   discarded: true,
 *   excludeIds: [123, 456] // Exclude these tab IDs
 * });
 */
export async function selectTabs(filters = {}) {
  const {
    windowId = null,
    currentWindow = false,
    grouped = null,
    pinned = null,
    active = null,
    domain = null,
    url = null,
    maxAge = null,
    minAge = null,
    audible = null,
    muted = null,
    discarded = null,
    autoDiscardable = null,
    duplicates = false,
    status = null,
    title = null,
    excludeIds = []
  } = filters;

  // Build Chrome tabs.query object from applicable filters
  const query = {};

  if (windowId !== null) query.windowId = windowId;
  if (currentWindow) query.currentWindow = true;
  if (pinned !== null) query.pinned = pinned;
  if (active !== null) query.active = active;
  if (audible !== null) query.audible = audible;
  if (muted !== null) query.muted = muted;
  if (discarded !== null) query.discarded = discarded;
  if (autoDiscardable !== null) query.autoDiscardable = autoDiscardable;
  if (status !== null) query.status = status;
  if (title !== null) query.title = title;

  // Handle grouped/ungrouped (Chrome uses groupId = -1 for ungrouped)
  if (grouped === false) {
    query.groupId = -1;
  }

  // URL patterns if Chrome supports them
  if (url && typeof url === 'string') {
    query.url = url;
  } else if (url && Array.isArray(url)) {
    query.url = url;
  }

  // Query tabs
  const tabs = await chrome.tabs.query(query);

  // Apply filters that Chrome can't handle directly
  let filtered = tabs;

  // Filter by grouped status if grouped === true
  if (grouped === true) {
    filtered = filtered.filter(tab => tab.groupId && tab.groupId !== -1);
  }

  // Filter by domain
  if (domain) {
    const domains = Array.isArray(domain) ? domain : [domain];
    filtered = filtered.filter(tab => {
      if (!tab.url) return false;
      try {
        const tabUrl = new URL(tab.url);
        const tabDomain = tabUrl.hostname.toLowerCase().replace('www.', '');
        return domains.some(d => {
          const searchDomain = d.toLowerCase().replace('www.', '');
          return tabDomain === searchDomain || tabDomain.endsWith('.' + searchDomain);
        });
      } catch {
        return false;
      }
    });
  }

  // Filter by the time since the last use
  if (maxAge !== null || minAge !== null) {
    filtered = (await addTabTimes(filtered)).filter(tab => isUnusedFor(tab, minAge, maxAge));
  }

  // Filter by duplicates
  if (duplicates) {
    const urlCounts = new Map();
    const normalizedUrls = new Map();

    // First pass: count occurrences
    for (const tab of filtered) {
      const normalized = getDuplicateKey(tab);
      if (!normalized) continue;
      if (!urlCounts.has(normalized)) {
        urlCounts.set(normalized, []);
      }
      urlCounts.get(normalized).push(tab);
      normalizedUrls.set(tab.id, normalized);
    }

    // Second pass: only keep tabs that have duplicates
    filtered = filtered.filter(tab => {
      const normalized = normalizedUrls.get(tab.id);
      return normalized && urlCounts.get(normalized).length > 1;
    });
  }

  // Exclude specific tab IDs
  if (excludeIds && excludeIds.length > 0) {
    const excludeSet = new Set(excludeIds);
    filtered = filtered.filter(tab => !excludeSet.has(tab.id));
  }

  // Return standardized tab info
  return filtered.map(tab => ({
    id: tab.id,
    windowId: tab.windowId,
    url: tab.url || '',
    title: tab.title || '',
    index: tab.index,
    pinned: tab.pinned,
    groupId: tab.groupId,
    lastAccessed: tab.lastAccessed
  }));
}

/**
 * Helper: Get current window ID
 */
export async function getCurrentWindowId() {
  const [currentTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return currentTab?.windowId ?? null;
}

const anyOf = names => new RegExp(`^(${names.join('|')})$`);

/**
 * Parameters that say where a visitor came from, and never what a page shows.
 */
const TRACKING_PARAMS = anyOf([
  'utm_.*', '_ga', '_gid', '_gl', 'gclid', 'gclsrc', 'gbraid', 'wbraid', 'dclid', 'gad_(source|campaignid)', 'srsltid', // Google
  'fbclid', 'mibextid', '__cft__.*', '__tn__', '__xts__.*', '__eep__', 'igshid', 'igsh', // Facebook, Instagram
  'msclkid', 'yclid', 'ysclid', 'twclid', 'ttclid', 'li_fat_id', '_openstat', 'ref_src', 'ref_url', // Other networks
  'mc_cid', 'mc_eid', 'mkt_tok', '_hsenc', '_hsmi', '__hs.*', 'hsCtaTracking', 'vero_(id|conv)', 'oly_(anon|enc)_id', 'wickedid', // Newsletters
  'wprov' // Wikipedia
]);

const isNoTracking = name => !TRACKING_PARAMS.test(name);

/** For pages whose path or ID says what they show: only these parameters can change it */
const only = (...names) => name => names.includes(name);

/** For searches and other pages that parameters describe: everything counts, except what is known not to matter */
const allBut = (...names) => {
  const ignored = anyOf(names);
  return name => !ignored.test(name) && isNoTracking(name);
};

/**
 * Well-known pages, as [host and path, whether a parameter matters]. These sites add many more
 * parameters for their own use. Use only() if nothing else can change what a page shows, and
 * allBut() for every kind of search: no list of what can narrow a search is ever complete.
 */
const KNOWN_PAGES = [
  [/(^|\.)youtube\.com\/watch$/, only('v', 'list', 't', 'lc')],
  [/(^|\.)youtube\.com\/(shorts|live)\//, only('t', 'lc')],
  [/^youtu\.be\//, only('v', 'list', 't', 'lc')],
  [/^(www\.)?google\.[a-z]{2,3}(\.[a-z]{2})?\/search$/, allBut(
    'ei', 'sei', 'ved', 'vet', 'sa', 'sxsrf', 'sca_(esv|upv)', 'gs_(l|lp|lcp|lcrp)', 'sclient', 'uact', 'iflsig', 'usg', 'cshid', 'fbs', 'ictx',
    'oq', 'aq[ils]?', 'spell', 'source', 'sourceid', 'client', 'channel', 'rlz', 'ie', 'oe', 'prmd', 'biw', 'bih', 'dpr', 'gws_rd', 'gfe_rd'
  )],
  [/^docs\.google\.com\/(document|spreadsheets|presentation)\/(u\/\d+\/)?d\/[^/]+\/(edit|view|preview)$/, only('tab', 'gid', 'range', 'fvid', 'disco')],
  [/^drive\.google\.com\/(file\/d|drive\/(.*\/)?folders)\//, only()],
  [/^(www\.)?amazon\.[a-z]{2,3}(\.[a-z]{2})?\/s$/, allBut(
    'ref_?', 'qid', 'crid', 'sprefix', 'rnid', 'ds', 'dc', 'xpid', 'dib', 'dib_tag', 'sr', 'content-id', 'p[df]_rd_.*', '_encoding', 'ie', '__mk_.*',
    'tag', 'ascsubtag', 'linkCode', 'linkId', 'camp', 'creative', 'hv[a-z]+', 'hydadcr', 'adgrpid', 'mcid'
  )],
  [/^(www\.)?amazon\.[a-z]{2,3}(\.[a-z]{2})?\/(.*\/)?(dp|gp\/product)\//, only('smid', 'm')],
  [/^github\.com\/[^/]+\/[^/]+\/(issues|pull|discussions)\/\d+$/, only('issue', 'sort')],
  [/(^|\.)(stackoverflow|stackexchange|superuser|serverfault|askubuntu)\.com\/(questions|q|a)\/\d+/, only('page', 'tab', 'answertab')],
  [/(^|\.)reddit\.com\/(.*\/)?comments\//, only('context', 'depth', 'limit', 'sort')],
  [/(^|\.)(twitter|x)\.com\/[^/]+\/status\/\d+/, only()],
  [/(^|\.)facebook\.com\/(photo|photo\.php|permalink\.php|story\.php|watch)$/, allBut(
    'ref', 'refid', 'fref', 'hc_(ref|location)', 'type', 'theater', 'notif_(id|t)', 'extid', 'rdid', 'share_url', 'wtsid', 'acontext', 'paipv', 'eav', '_rd[cr]'
  )],
  [/(^|\.)linkedin\.com\/((posts|pulse|feed\/update|jobs\/view)\/|(in|company)\/[^/]+$)/, only('commentUrn', 'dashCommentUrn', 'replyUrn', 'dashReplyUrn', 'locale')],
  [/(^|\.)instagram\.com\/(.*\/)?(p|reel|tv)\//, only('img_index')],
  [/(^|\.)medium\.com\/.*-[0-9a-f]{8,12}$/, only()],
  [/(^|\.)substack\.com\/p\//, only()],
  [/^open\.spotify\.com\/(.*\/)?(track|album|playlist|artist|show|episode)\//, only('t')]
];

/** Web apps whose whole address is after the "#" */
const HASH_APPS = ['mail.google.com', 'web.telegram.org'];

/** What some websites put after the "#" for a place on a page, although it does not look like one */
const KNOWN_PLACES = [
  [/^docs\.google\.com$/, /^#(heading|bookmark|slide)=/],
  [/^(www\.)?google\./, /^#ip=\d+$/] // How many results are shown
];

/**
 * Normalize a URL for duplicate detection: two tabs show the same page if the results are equal.
 *
 * Closing a page that was needed is worse than leaving a copy open. So everything in an address
 * counts, unless it is known not to matter:
 * - Tracking parameters (`utm_source`, `fbclid`), and what well-known pages add for their own use
 * - The place on a page (`#section`), but not what a web app shows (`#/orders`)
 * - The order of parameters, how their letters are written ("+" or "%20"), default ports and a
 *   slash at the end
 *
 * @param {string} url - The URL to normalize
 * @returns {string} Normalized URL. What is not a URL stays as it is, and nothing becomes ''
 *
 * @example
 * normalizeUrlForDuplicates('https://example.com/post?utm_source=mail#intro');
 * // → 'https://example.com/post'
 *
 * normalizeUrlForDuplicates('https://news.ycombinator.com/item?id=1');
 * // → 'https://news.ycombinator.com/item?id=1' (another ID is another page)
 *
 * normalizeUrlForDuplicates('https://www.youtube.com/watch?v=abc123&feature=share');
 * // → 'https://www.youtube.com/watch?v=abc123'
 *
 * normalizeUrlForDuplicates('https://mail.google.com/mail/u/0/#inbox/abc');
 * // → 'https://mail.google.com/mail/u/0/#inbox/abc'
 */
export function normalizeUrlForDuplicates(url) {
  if (!url) return '';
  if (typeof url !== 'string') return url;

  // The URL constructor changes these too much
  if (/^(chrome:\/\/|chrome-extension:\/\/|data:|javascript:|about:)/.test(url)) {
    const hashIndex = url.indexOf('#');
    return hashIndex !== -1 && isPlaceOnPage(url.slice(hashIndex)) ? url.slice(0, hashIndex) : url;
  }

  let address;
  try {
    address = new URL(url); // Lowercases the host and drops default ports
  } catch {
    return url;
  }

  if (address.pathname.endsWith('/') && address.pathname !== '/') {
    address.pathname = address.pathname.slice(0, -1);
  }

  const { hostname, pathname } = address;
  const matters = KNOWN_PAGES.find(([page]) => page.test(hostname + pathname))?.[1] ?? isNoTracking;
  address.search = readParams(address.search)
    .filter(([name]) => matters(name))
    .sort(([a], [b]) => (a < b ? -1 : Number(a > b))) // Keeps the order of equal names
    .map(param => param.join('='))
    .join('&');

  const isApp = HASH_APPS.includes(hostname);
  const isKnownPlace = KNOWN_PLACES.some(([site, place]) => site.test(hostname) && place.test(address.hash));
  if (isKnownPlace || pathname.endsWith('.pdf') || (!isApp && isPlaceOnPage(address.hash))) {
    address.hash = '';
  }
  return address.toString();
}

/**
 * Splits the parameters of an address into [name, value], each written in one certain way.
 *
 * URLSearchParams would do this, but it reads everything as UTF-8. Some websites still use an older
 * encoding for Russian, Japanese or Chinese. All of their letters would become the same "�", and
 * with them all searches.
 */
function readParams(search) {
  return search.slice(1).split('&').filter(Boolean).map(param => {
    const [name, ...value] = param.split('=');
    return [name, value.join('=')].map(rewriteEncoding);
  });
}

function rewriteEncoding(text) {
  const encoded = text.replace(/%(?![0-9a-f]{2})/gi, '%25').replace(/\+/g, ' ');
  try {
    return new URLSearchParams([['', decodeURIComponent(encoded)]]).toString().slice(1);
  } catch {
    return text.replace(/%[0-9a-f]{2}/gi, code => code.toUpperCase()); // Not UTF-8
  }
}

/**
 * Whether the end of an address, from the "#" on, only names a place on the page. Web apps also
 * put there what they show ("#/orders", "#!/page", "#id=7") or even the user's work.
 */
function isPlaceOnPage(hash) {
  const [place] = hash.split(':~:'); // The rest is text that Chrome highlights
  return place.length < 100 && !/[/=]|^#!/.test(place);
}

/**
 * Get the key that duplicate tabs have in common.
 *
 * A tab that is still on its way to a page has no key: its URL is empty, or it is the page the
 * tab is leaving. Such tabs look alike without being duplicates of anything.
 *
 * A private tab is no copy of a normal one: other people may be signed in there.
 *
 * @param {Object} tab - Chrome tab object
 * @returns {string} Normalized URL, or '' if the tab cannot be compared yet
 */
export function getDuplicateKey(tab) {
  const key = normalizeUrlForDuplicates(tab.url);
  const isLeaving = tab.pendingUrl && normalizeUrlForDuplicates(tab.pendingUrl) !== key;
  if (isLeaving || !key) return '';
  return tab.incognito ? `incognito:${key}` : key;
}

/** Whether the time since the last use of a tab is within the limits. If it is not known, it is */
function isUnusedFor(tab, minAge, maxAge) {
  const lastUse = getLastUse(tab);
  if (!lastUse) return true;
  const unusedFor = Date.now() - lastUse;
  return (maxAge === null || unusedFor <= maxAge) && (minAge === null || unusedFor >= minAge);
}

/**
 * Test if a single tab matches the filter criteria.
 * Useful for rules engine to test tabs without querying.
 *
 * @param {Object} tab - Chrome tab object to test
 * @param {Object} filters - Same filter criteria as selectTabs
 * @returns {boolean} True if tab matches all criteria
 */
export function matchesFilter(tab, filters = {}) {
  const {
    windowId = null,
    grouped = null,
    pinned = null,
    active = null,
    domain = null,
    url = null,
    maxAge = null,
    minAge = null,
    audible = null,
    muted = null,
    discarded = null,
    autoDiscardable = null,
    duplicates = false,
    status = null,
    title = null,
    excludeIds = []
  } = filters;

  // Check windowId
  if (windowId !== null && tab.windowId !== windowId) return false;

  // Check grouped status
  if (grouped !== null) {
    const isGrouped = tab.groupId && tab.groupId !== -1;
    if (grouped && !isGrouped) return false;
    if (!grouped && isGrouped) return false;
  }

  // Check pinned status
  if (pinned !== null && tab.pinned !== pinned) return false;

  // Check active status
  if (active !== null && tab.active !== active) return false;

  // Check audible status
  if (audible !== null && tab.audible !== audible) return false;

  // Check muted status
  if (muted !== null && tab.mutedInfo?.muted !== muted) return false;

  // Check discarded status
  if (discarded !== null && tab.discarded !== discarded) return false;

  // Check auto-discardable status
  if (autoDiscardable !== null && tab.autoDiscardable !== autoDiscardable) return false;

  // Check status
  if (status !== null && tab.status !== status) return false;

  // Check title pattern
  if (title !== null && !tab.title?.includes(title)) return false;

  // Check domain
  if (domain) {
    if (!tab.url) return false;
    try {
      const tabUrl = new URL(tab.url);
      const tabDomain = tabUrl.hostname.toLowerCase().replace('www.', '');
      const domains = Array.isArray(domain) ? domain : [domain];
      const matches = domains.some(d => {
        const searchDomain = d.toLowerCase().replace('www.', '');
        return tabDomain === searchDomain || tabDomain.endsWith('.' + searchDomain);
      });
      if (!matches) return false;
    } catch {
      return false;
    }
  }

  // Check URL pattern
  if (url) {
    if (!tab.url) return false;
    const patterns = Array.isArray(url) ? url : [url];
    const matches = patterns.some(pattern => {
      // Simple wildcard matching (could be enhanced)
      const regex = pattern.replace(/\*/g, '.*');
      return new RegExp(regex).test(tab.url);
    });
    if (!matches) return false;
  }

  // Check age
  if (!isUnusedFor(tab, minAge, maxAge)) return false;

  // Check excluded IDs
  if (excludeIds && excludeIds.length > 0) {
    if (excludeIds.includes(tab.id)) return false;
  }

  // Note: duplicates filter requires comparing with other tabs,
  // so it can't be tested on a single tab
  if (duplicates) {
    console.warn('Duplicate filter cannot be tested on single tab');
    return true; // Pass through, needs batch context
  }

  return true;
}

/**
 * Select tabs that match a rule's conditions
 *
 * Conditions are evaluated by ruleConditions.js. A condition that cannot be checked (blank value,
 * unknown subject, page not loaded yet) never matches.
 *
 * @param {Object} rule - The rule object with conditions
 * @param {Array} tabs - Optional tab array, from addTabTimes() (queries all if not provided)
 * @param {Array} windows - Optional window array for context
 * @param {Object} [options]
 * @param {boolean} [options.skipPinned=false] - Leave pinned tabs alone, unless the rule is itself
 *   about pinned tabs (see isAboutPinnedTabs). The `skipPinned` flag of a rule overrides this.
 * @returns {Promise<Array>} Tabs that match the rule with all their properties
 */
export async function selectTabsMatchingRule(rule, tabs = null, windows = null, { skipPinned = false } = {}) {
  if (!tabs) {
    tabs = await addTabTimes(await chrome.tabs.query({}));
  }

  if (!windows) {
    windows = await chrome.windows.getAll();
  }

  const conditions = getRuleConditions(rule);
  const context = await getConditionContext(conditions, tabs, windows);

  const protectPinned = (rule.flags?.skipPinned ?? skipPinned) && !isAboutPinnedTabs(rule);
  return tabs.filter(tab => {
    if (protectPinned && tab.pinned) return false;
    return matchesConditions(tab, conditions, context);
  });
}

/**
 * Selects the tabs that a rule should leave open although it matches them. A rule that closes tabs
 * because they are duplicates would close every copy of a page. The last one is no duplicate any
 * more, so it stays, unless the rule matches it for another reason.
 *
 * @param {Object} rule - Rule object with conditions
 * @param {Object[]} matches - The tabs that it matches (from selectTabsMatchingRule)
 * @param {Object[]} [tabs] - All open tabs (will query if not provided)
 * @param {Object[]} [windows] - All windows (will query if not provided)
 * @returns {Promise<Object[]>} One tab for each page of which no other copy stays open: a pinned
 *   one, or else the one that the user is looking at, or else the oldest
 */
export async function selectLastCopies(rule, matches, tabs = null, windows = null) {
  const conditions = getRuleConditions(rule);
  if (!usesSubject(conditions, 'duplicate')) return [];

  tabs ??= await chrome.tabs.query({});
  windows ??= await chrome.windows.getAll();
  const context = await getConditionContext(conditions, tabs, windows);
  const focusedWindowId = await getLastFocusedWindowId();

  const matchedIds = new Set(matches.map(tab => tab.id));
  const otherPages = new Set(tabs.filter(tab => !matchedIds.has(tab.id)).map(tab => tab.dupeKey));
  return groupCopies(matches)
    .filter(([{ dupeKey }]) => !otherPages.has(dupeKey))
    .map(copies => copies.filter(tab => !matchesConditions(tab, conditions, { ...context, duplicates: new Set() })))
    .filter(copies => copies.length > 0)
    .map(copies => pickCopyToKeep(copies, { keep: 'preferred', focusedWindowId }));
}

/**
 * Selects the tabs that a rule should leave in their groups although it groups them. Otherwise rules
 * would empty the groups that the user has made, and two rules that group the same tabs would take
 * them from each other with every page that loads.
 *
 * A tab only changes its group if it is in that of another domain: a tab that is opened from a link
 * starts out in the group of the page with the link. Rules that ask about groups decide themselves.
 *
 * @param {Object} rule - Rule object with conditions
 * @param {Object[]} matches - The tabs that it matches (from selectTabsMatchingRule)
 * @returns {Promise<Object[]>} The tabs that stay where they are
 */
export async function selectTabsToKeepGrouped(rule, matches) {
  const conditions = getRuleConditions(rule);
  if (usesSubject(conditions, 'group') || usesSubject(conditions, 'group_name')) return [];

  const grouped = matches.filter(tab => tab.groupId && tab.groupId !== -1);
  if (grouped.length === 0) return [];

  const titles = await getGroupTitles();
  return grouped.filter(tab => {
    const title = titles.get(tab.groupId) ?? '';
    const isDomain = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(title);
    return !isDomain || title === extractDomainForGrouping(tab.url);
  });
}

/**
 * Get the window that the user is looking at. While the popup is open, no window is `focused`.
 *
 * @param {Object} [chromeApi=chrome] - Chrome API object (dependency injection for tests)
 * @returns {Promise<number|null>} Window ID, or null if there is no window
 */
export async function getLastFocusedWindowId(chromeApi = chrome) {
  try {
    return (await chromeApi.windows.getLastFocused()).id;
  } catch {
    return null;
  }
}

/**
 * Get what matchesConditions needs to know about all tabs
 * @private
 */
async function getConditionContext(conditions, tabs, windows) {
  const context = buildRuleContext(tabs, windows);
  if (usesSubject(conditions, 'group_name')) {
    context.groupTitles = await getGroupTitles();
  }
  return context;
}

/** @private */
async function getGroupTitles() {
  const groups = await chrome.tabGroups.query({});
  return new Map(groups.map(group => [group.id, group.title || '']));
}

/**
 * Get the conditions of a rule: `when`, or `conditions` in older rules
 * @private
 */
function getRuleConditions(rule) {
  if (rule.when) return rule.when;

  // In older rules an empty object means every tab
  const isEmptyObject = rule.conditions && Object.keys(rule.conditions).length === 0;
  return isEmptyObject ? { all: [] } : rule.conditions;
}

/**
 * Whether a rule decides about pinned tabs itself, so that the general protection of pinned tabs
 * must not get in its way: it has a condition about them, or it unpins tabs.
 * @private
 */
function isAboutPinnedTabs(rule) {
  const actions = [rule.then || rule.actions || []].flat();
  return usesSubject(getRuleConditions(rule), 'pinned') ||
    actions.some(action => (action.action || action.type) === 'unpin');
}

/**
 * Add the derived fields that conditions use to each tab, and count duplicates and domains
 * @private
 * @param {Array} tabs - Array of tabs to build context from
 * @param {Array} windows - Array of windows for context
 * @returns {Object} Context for matchesConditions
 */
function buildRuleContext(tabs, windows) {
  const tabsByDupeKey = new Map();
  const domainCounts = new Map();

  for (const tab of tabs) {
    // Add derived fields
    tab.domain = tab.domain || extractDomain(tab.url);
    tab.dupeKey = tab.dupeKey || getDuplicateKey(tab);

    // Get categories for this domain
    const categories = getCategoriesForDomain(tab.domain);
    tab.category = categories.length > 0 ? categories[0] : 'unknown';
    tab.categories = categories.length > 0 ? categories : ['unknown'];

    // A tab is at least as old as its last use, if it is not known when it was opened
    if (tab.createdAt) {
      tab.age = Date.now() - tab.createdAt;
    } else if (tab.lastAccessed) {
      tab.age = Date.now() - tab.lastAccessed;
    }

    const lastUse = getLastUse(tab);
    if (lastUse) {
      tab.last_access = Date.now() - lastUse;
    }

    domainCounts.set(tab.domain, (domainCounts.get(tab.domain) || 0) + 1);
    if (tab.dupeKey) {
      if (!tabsByDupeKey.has(tab.dupeKey)) tabsByDupeKey.set(tab.dupeKey, []);
      tabsByDupeKey.get(tab.dupeKey).push(tab);
    }
  }

  const duplicates = new Set();
  for (const sameTabs of tabsByDupeKey.values()) {
    if (sameTabs.length > 1) {
      sameTabs.forEach(tab => duplicates.add(tab.id));
    }
  }

  return { windows, duplicates, domainCounts };
}

// Pre-built filter combinations for common use cases
export const CommonFilters = {
  // All ungrouped tabs in current window
  ungroupedInWindow: (windowId) => ({
    windowId,
    grouped: false
  }),

  // All tabs from a specific domain
  byDomain: (domain, windowId = null) => ({
    domain,
    ...(windowId && { windowId })
  }),

  // Old tabs that haven't been accessed recently
  stale: (days = 7, windowId = null) => ({
    minAge: days * 24 * 60 * 60 * 1000,
    ...(windowId && { windowId })
  }),

  // Duplicate tabs
  duplicates: (windowId = null) => ({
    duplicates: true,
    ...(windowId && { windowId })
  }),

  // Audible tabs (playing sound)
  audible: (windowId = null) => ({
    audible: true,
    ...(windowId && { windowId })
  }),

  // Discarded (suspended) tabs
  suspended: (windowId = null) => ({
    discarded: true,
    ...(windowId && { windowId })
  }),

  // Pinned tabs
  pinned: (windowId = null) => ({
    pinned: true,
    ...(windowId && { windowId })
  })
};

/**
 * Calculates comprehensive tab statistics for UI display.
 *
 * Performs single-pass accumulation for optimal performance with large tab counts (200+).
 * The function queries all tabs/windows/groups once, then processes the entire dataset in
 * a single loop to compute all statistics simultaneously. This is significantly faster than
 * making multiple separate queries or passes.
 *
 * Statistics calculated:
 * - Total tabs, windows, and groups across all windows
 * - Pinned tabs count
 * - Duplicate tabs count: how many "Close Duplicates" would close
 * - Top 5 domains by tab count (sorted descending)
 *
 * Includes performance instrumentation that measures query time vs processing time to help
 * identify bottlenecks. Performance metrics are logged to console for analysis.
 *
 * Used by popup and dashboard header to display tab overview.
 *
 * @param {Object} [options]
 * @param {boolean} [options.protectPinned=false] - Whether "Close Duplicates" leaves pinned tabs open
 * @returns {Promise<TabStatistics>} Statistics object with performance metrics
 *
 * @typedef {Object} TabStatistics
 * @property {number} totalTabs - Total number of tabs across all windows
 * @property {number} totalWindows - Total number of open windows
 * @property {number} groupedTabs - Number of tab groups (not tabs in groups)
 * @property {number} pinnedTabs - Number of pinned tabs
 * @property {number} duplicates - Number of duplicate tabs (excludes originals - only counts extras)
 * @property {DomainCount[]} topDomains - Top 5 domains by tab count, sorted descending
 * @property {PerformanceMetrics} performanceMetrics - Performance measurement data
 *
 * @typedef {Object} DomainCount
 * @property {string} domain - Domain name (e.g., 'github.com')
 * @property {number} count - Number of tabs from this domain
 *
 * @typedef {Object} PerformanceMetrics
 * @property {number} queryTime - Chrome API query time in milliseconds
 * @property {number} processingTime - Processing/calculation time in milliseconds
 * @property {number} totalTime - Total execution time in milliseconds
 * @property {number} tabCount - Number of tabs processed
 *
 * @example
 * // Display statistics in popup header
 * import { getTabStatistics } from './services/selection/selectTabs.js';
 *
 * const stats = await getTabStatistics();
 * console.log(`${stats.totalTabs} tabs in ${stats.totalWindows} windows`);
 * console.log(`${stats.duplicates} duplicates, ${stats.pinnedTabs} pinned`);
 * console.log(`Top domain: ${stats.topDomains[0].domain} (${stats.topDomains[0].count} tabs)`);
 *
 * @example
 * // Monitor performance with large tab counts
 * const stats = await getTabStatistics();
 * console.log(`Processed ${stats.performanceMetrics.tabCount} tabs in ${stats.performanceMetrics.totalTime}ms`);
 * console.log(`Avg: ${(stats.performanceMetrics.processingTime / stats.totalTabs).toFixed(2)}ms/tab`);
 */
export async function getTabStatistics({ protectPinned = false } = {}) {
  const startTotal = performance.now();

  // Measure Chrome API query time
  const startQuery = performance.now();
  const tabs = await chrome.tabs.query({});
  const windows = await chrome.windows.getAll();
  const groups = await chrome.tabGroups.query({});
  const queryTime = performance.now() - startQuery;

  // Measure processing time
  const startProcessing = performance.now();

  const stats = {
    totalTabs: tabs.length,
    totalWindows: windows.length,
    groupedTabs: groups.length, // Number of groups, not tabs in groups
    pinnedTabs: 0,
    duplicates: 0,
    topDomains: []
  };

  // Single-pass accumulation
  const domainCounts = new Map(); // domain -> count

  for (const tab of tabs) {

    // Count pinned tabs
    if (tab.pinned) {
      stats.pinnedTabs++;
    }

    // Count websites: pages of Chrome and of extensions have no domain
    const domain = extractDomainForGrouping(tab.url);
    if (domain) {
      domainCounts.set(domain, (domainCounts.get(domain) || 0) + 1);
    }
  }

  const tabsWithKeys = tabs.map(tab => ({ ...tab, dupeKey: getDuplicateKey(tab) }));
  stats.duplicates = selectCopiesToClose(tabsWithKeys, { protectPinned }).length;

  // Get top 5 domains by count
  stats.topDomains = Array.from(domainCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([domain, count]) => ({ domain, count }));

  const processingTime = performance.now() - startProcessing;
  const totalTime = performance.now() - startTotal;

  // Add performance metrics for analysis
  stats.performanceMetrics = {
    queryTime: Math.round(queryTime * 100) / 100,
    processingTime: Math.round(processingTime * 100) / 100,
    totalTime: Math.round(totalTime * 100) / 100,
    tabCount: tabs.length
  };

  // Log performance for analysis (use string formatting for proper display in logs)
  console.log(
    `[TabStatistics] Performance: ${tabs.length} tabs, ` +
    `query=${stats.performanceMetrics.queryTime}ms, ` +
    `processing=${stats.performanceMetrics.processingTime}ms, ` +
    `total=${stats.performanceMetrics.totalTime}ms, ` +
    `avg=${Math.round((processingTime / tabs.length) * 1000) / 1000}ms/tab`
  );

  return stats;
};

/**
 * Extract domain from URL - exported for engine compatibility
 * @param {string} url - URL to extract domain from
 * @returns {string} Domain (e.g., 'example.com')
 */
export { extractDomain };

/**
 * Generate duplicate key - alias for normalizeUrlForDuplicates
 * Exported for backward compatibility with v1 engine
 * @param {string} url - URL to generate key for
 * @returns {string} Normalized URL for duplicate detection
 */
export function generateDupeKey(url) {
  return normalizeUrlForDuplicates(url);
}

/**
 * Extract origin information from a referrer URL
 * Recognizes common sources like Gmail, search engines, social media
 * @param {string} referrer - The referrer URL
 * @returns {string} Origin identifier (e.g., 'gmail', 'search', 'direct')
 */
export function extractOrigin(referrer) {
  if (!referrer) return 'direct';

  // Check for known origins
  if (referrer.includes('mail.google.com')) return 'gmail';
  if (referrer.includes('google.com/search')) return 'search';
  if (referrer.includes('bing.com/search')) return 'search';
  if (referrer.includes('duckduckgo.com')) return 'search';
  if (referrer.includes('reddit.com')) return 'reddit';
  if (referrer.includes('twitter.com') || referrer.includes('x.com')) return 'twitter';
  if (referrer.includes('facebook.com')) return 'facebook';
  if (referrer.includes('linkedin.com')) return 'linkedin';
  if (referrer.includes('slack.com')) return 'slack';

  // Handle special protocols
  if (referrer.startsWith('chrome://') ||
      referrer.startsWith('chrome-extension://') ||
      referrer.startsWith('file://') ||
      referrer.startsWith('data:')) {
    return 'direct';
  }

  // Extract domain as origin for others
  const domain = extractDomain(referrer);
  return domain || 'direct';
}

/**
 * Normalize URL - alias for normalizeUrlForDuplicates
 * Exported for backward compatibility
 * @param {string} url - URL to normalize
 * @returns {string} Normalized URL
 */
export function normalizeUrl(url) {
  return normalizeUrlForDuplicates(url);
}

/**
 * Check if two URLs or tab objects are duplicates
 * @param {string|object} url1 - First URL or tab object
 * @param {string|object} url2 - Second URL or tab object
 * @returns {boolean} True if the URLs are duplicates
 */
export function areDuplicates(url1, url2) {
  // Handle null/undefined
  if (!url1 && !url2) return true;
  if (!url1 || !url2) return false;

  // Extract URLs from tab objects if necessary
  const u1 = typeof url1 === 'object' ? url1.url : url1;
  const u2 = typeof url2 === 'object' ? url2.url : url2;

  // Generate and compare dupe keys
  return generateDupeKey(u1) === generateDupeKey(u2);
}

/**
 * Find all duplicate URLs in a list of tabs
 * @param {Array} tabs - Array of tab objects
 * @returns {Map} Map of dupe keys to arrays of duplicate tabs
 */
export function findDuplicates(tabs) {
  const dupeGroups = new Map();

  for (const tab of tabs) {
    const dupeKey = getDuplicateKey(tab);
    if (!dupeKey) continue;

    if (!dupeGroups.has(dupeKey)) {
      dupeGroups.set(dupeKey, []);
    }
    dupeGroups.get(dupeKey).push(tab);
  }

  // Filter out non-duplicates (single tab groups)
  for (const [key, tabList] of dupeGroups.entries()) {
    if (tabList.length <= 1) {
      dupeGroups.delete(key);
    }
  }

  return dupeGroups;
}
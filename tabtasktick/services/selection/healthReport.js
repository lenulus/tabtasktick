/**
 * @file healthReport - What there is to tidy up now, and the rule for each kind of it
 *
 * @description
 * The suggestions on the overview. Each one is a rule template (see ruleTemplates.js) together with the
 * tabs that the rule would change now. The rules engine finds them, so a suggestion always says exactly
 * what its buttons do.
 *
 * A rule that the user has added from the template already, and that is off, is suggested itself: there
 * would be two of them otherwise. If it is on, or if the user has changed what it does, there is nothing
 * to suggest.
 *
 * @module services/selection/healthReport
 *
 * @architecture
 * - Layer: Selection Service (read-only)
 * - Dependencies: ruleTemplates, ruleProtection, meetingPages, lastUse, domainUtils, sameValue
 * - Used By: background, which gives it the open tabs and the preview of the rules engine
 */

import { withDefaultFlags } from './ruleProtection.js';
import { extractDomainForGrouping } from '../utils/domainUtils.js';
import { getLastUse } from '../utils/lastUse.js';
import { getMeetingPage } from '../utils/meetingPages.js';
import { DEFAULT_TAB_LIMIT, getRuleTemplates } from '../utils/ruleTemplates.js';
import { isSameValue } from '../utils/sameValue.js';

/** All suggestions, in the order in which they are shown. `minTabs`: fewer are not worth a suggestion */
const SUGGESTIONS = [
  { id: 'duplicates', templateId: 'sample_2' },
  { id: 'meetings', templateId: 'close_meetings' },
  { id: 'tabLimit', templateId: 'limit_tabs' },
  { id: 'oldTabs', templateId: 'close_unused' },
  { id: 'aiChats', templateId: 'close_ai_chats' },
  { id: 'media', templateId: 'close_media' },
  { id: 'articles', templateId: 'snooze_articles' },
  { id: 'chromePages', templateId: 'sample_5', minTabs: 3 },
  { id: 'unused', templateId: 'suspend_unused', minTabs: 10 },
  { id: 'groups', templateId: 'sample_3' }
];

/**
 * The rule that belongs to a suggestion.
 *
 * @param {string} id - ID of a suggestion
 * @param {Object} options
 * @param {Object[]} options.rules - The stored rules
 * @param {Object} options.settings - Settings of the user, for what a new rule leaves alone
 * @param {number} [options.tabLimit] - How many tabs the user wants to keep at most. If it is not
 *   given, as many as the rule that is stored, or DEFAULT_TAB_LIMIT
 * @returns {{rule: Object, description: string, isStored: boolean}|null} The rule as it would be when
 *   it is turned on. It has an ID only if it is stored. Null if there is nothing to suggest
 */
export function getSuggestedRule(id, { rules, settings, tabLimit }) {
  const { templateId } = SUGGESTIONS.find(suggestion => suggestion.id === id);
  const storedRules = rules.filter(rule => rule.originalSampleId === templateId);
  const getTemplate = limit => getRuleTemplates({ tabLimit: limit }).find(template => template.id === templateId);

  const stored = storedRules.find(rule => doesTheSame(rule, getTemplate()));
  if (storedRules.some(rule => rule.enabled) || (storedRules.length > 0 && !stored)) return null;

  const { id: originalSampleId, description, ...template } = getTemplate(tabLimit ?? stored?.tabLimit?.count ?? DEFAULT_TAB_LIMIT);
  if (!stored) {
    return { rule: withDefaultFlags({ ...template, originalSampleId, enabled: true }, settings), description, isStored: false };
  }

  const rule = { ...stored, enabled: true };
  if (template.tabLimit) {
    if (stored.name === getTemplate(stored.tabLimit.count).name) rule.name = template.name; // The number is in the name
    rule.tabLimit = template.tabLimit;
  }
  return { rule, description, isStored: true };
}

/** Whether a stored rule still does what its template does. How many tabs it allows can be another number */
function doesTheSame(rule, template) {
  const getParts = ({ when, then, tabLimit }) => [when, then, tabLimit && [tabLimit.scope, tabLimit.onlyAsNeeded]];
  return isSameValue(getParts(rule), getParts(template));
}

/**
 * Finds what there is to tidy up now, and changes nothing.
 *
 * @param {Object} options
 * @param {chrome.tabs.Tab[]} options.tabs - All open tabs, from addTabTimes()
 * @param {Object[]} options.rules - The stored rules
 * @param {Object} options.settings - Settings of the user
 * @param {string[]} [options.hidden] - IDs of suggestions that the user does not want to see
 * @param {number} [options.tabLimit] - The limit that the user has chosen on the page
 * @param {function(Object): Promise<{matches: Object[]}>} options.preview - Says which tabs a rule
 *   would change now, such as previewRule of the rules engine
 * @returns {Promise<{tabs: number, windows: number, suggestions: Suggestion[]}>}
 *
 * @typedef {Object} Suggestion
 * @property {string} id
 * @property {string} ruleName
 * @property {string} description - What the rule does
 * @property {boolean} isStored - Whether the user has the rule already, switched off
 * @property {boolean} isHidden
 * @property {{id: number, title: string, url: string, lastUsed: number, meeting: string|null}[]} tabs -
 *   Those that the rule would change now, in their order in the windows. For `tabLimit`, those that were
 *   not used for longest are first
 * @property {{name: string, tabs: number}[]} [groups] - Only for `groups`: what it would sort them into
 * @property {number} [limit] - Only for `tabLimit`: how many tabs the rule allows
 */
export async function getHealthReport({ tabs, rules, settings, hidden = [], tabLimit, preview }) {
  const openTabs = new Map(tabs.map(tab => [tab.id, tab]));
  const suggestions = [];

  for (const { id, minTabs = 1 } of SUGGESTIONS) {
    const suggested = getSuggestedRule(id, { rules, settings, tabLimit });
    if (!suggested) continue;

    const { rule, description, isStored } = suggested;
    const { matches } = await preview(rule);
    // While the user looks for the right limit, it can be one that is not exceeded
    const isChoosing = id === 'tabLimit' && tabLimit !== undefined;
    if (matches.length < minTabs && !isChoosing) continue;

    const changed = matches.map(match => openTabs.get(match.id));
    if (id === 'tabLimit') changed.sort((a, b) => getLastUse(a) - getLastUse(b)); // As the rule picks them
    suggestions.push({
      id,
      ruleName: rule.name,
      description,
      isStored,
      isHidden: hidden.includes(id),
      tabs: changed.map(tab => ({ id: tab.id, title: tab.title, url: tab.url, lastUsed: getLastUse(tab), meeting: getMeetingPage(tab.url) })),
      ...(id === 'groups' && { groups: countGroups(changed) }),
      ...(id === 'tabLimit' && { limit: rule.tabLimit.count })
    });
  }

  return { tabs: tabs.length, windows: new Set(tabs.map(tab => tab.windowId)).size, suggestions };
}

/**
 * Says what each rule template would do now, and changes nothing.
 *
 * @param {Object} options
 * @param {Object} options.settings - Settings of the user, for what a new rule leaves alone
 * @param {function(Object): Promise<{matches: Object[]}>} options.preview - As for getHealthReport
 * @returns {Promise<{id: string, action: string, tabs: number}[]>} ID of each template, what it does,
 *   such as 'close', and with how many tabs
 */
export async function getTemplatePreviews({ settings, preview }) {
  const previews = [];
  for (const { id, ...template } of getRuleTemplates()) {
    const { matches } = await preview(withDefaultFlags(template, settings));
    previews.push({ id, action: template.then[0].type, tabs: matches.length });
  }
  return previews;
}

/** Groups never span windows: each website gets one in every window. `windows` is how many that are */
function countGroups(tabs) {
  const websites = new Map();
  for (const { url, windowId } of tabs) {
    const name = extractDomainForGrouping(url);
    if (!websites.has(name)) websites.set(name, { name, url, tabs: 0, windowIds: new Set() });
    const website = websites.get(name);
    website.tabs++;
    website.windowIds.add(windowId);
  }
  return [...websites.values()]
    .map(({ windowIds, ...website }) => ({ ...website, windows: windowIds.size }))
    .sort((a, b) => b.tabs - a.tabs);
}

// Health Report Module
// On the overview: what there is to tidy up, with a rule for each kind of it, and what the rules did
// this week. What is found and what is done is up to the background (see healthReport.js)

import { getTimeAgo } from '../core/utils.js';
import { showNotification } from '../core/shared-utils.js';
import { t, tPlural } from '../../../services/utils/i18n.js';
import { escapeHtml } from '../../../services/utils/html.js';
import { getFaviconUrl } from '../../../services/utils/favicon.js';
import { sendMessage } from '../../../services/utils/messages.js';
import { extractDomain, isEmptyPage } from '../../../services/utils/domainUtils.js';
import { formatDuration } from '../../../services/utils/duration.js';
import { formatActionCounts, getActivityText } from '../../../services/utils/activityFormatter.js';
import { undo as takeBack } from '../../../services/utils/undo.js';

const LIMIT_STEP = 10;
const MINUTE_MS = 60 * 1000;

/** What the buttons of each suggestion do now, and what else there is to know that the text of the rule does not say */
const EFFECTS = {
  duplicates: ({ tabs }) => [tPlural('dashboard_health_closesNow', tabs.length)],
  meetings: ({ tabs }) => [tPlural('dashboard_health_closesNow', tabs.length)],
  tabLimit: ({ tabs }) => {
    if (tabs.length === 0) return [t('dashboard_health_belowLimit')];
    const unusedFor = Date.now() - Math.max(...tabs.map(tab => tab.lastUsed ?? 0));
    const effect = tPlural('dashboard_health_closesNow', tabs.length);
    return unusedFor > MINUTE_MS ? [effect, t('dashboard_health_tabLimitNote', formatDuration(unusedFor))] : [effect];
  },
  oldTabs: ({ tabs }) => [tPlural('dashboard_health_closesNow', tabs.length)],
  aiChats: ({ tabs }) => [tPlural('dashboard_health_closesNow', tabs.length), t('dashboard_health_aiChatsNote')],
  media: ({ tabs }) => [tPlural('dashboard_health_closesNow', tabs.length), t('dashboard_health_mediaNote')],
  articles: ({ tabs }) => [tPlural('dashboard_health_snoozesNow', tabs.length)],
  chromePages: ({ tabs }) => [tPlural('dashboard_health_closesNow', tabs.length)],
  unused: ({ tabs }) => [tPlural('dashboard_health_suspendsNow', tabs.length)],
  groups: ({ tabs }) => [tPlural('dashboard_health_groupsNow', tabs.length)]
};

let report = null;
let tabLimit; // Chosen with the buttons, until the page is loaded again
let isShowingHidden = false;
let onTabsChanged = () => {}; // Updates the rest of the page
let isBusy = false; // One thing at a time: the numbers of the others change with it
const openLists = new Set(); // IDs of suggestions
let shownHtml = null;
let shownResultsHtml = null;
let listenersAttached = false;

/**
 * What the user has done here: ID of the suggestion -> { suggestion, undoIds, actionCounts, ruleId, closedAts, closedTabs }.
 * `ruleId` is null if it was done only once. `closedTabs` are entries of the list of closed tabs, those
 * with `isOpen` were opened again from here. It stays on the page until the page is loaded again
 */
const done = new Map();

/**
 * Shows what there is to tidy up now. What the user has done here before stays in its place
 * @param {Function} [onChange] - Called after the user has changed tabs from here
 */
export async function loadHealthReport(onChange = onTabsChanged) {
  onTabsChanged = onChange;
  attachListeners();
  if (isBusy) return;
  try {
    const [loaded, closedTabs] = await Promise.all([
      sendMessage({ action: 'getHealthReport', tabLimit }),
      done.size > 0 ? sendMessage({ action: 'getClosedTabs' }) : []
    ]);
    if (isBusy) return; // The user was faster
    report = loaded;
    done.forEach(result => updateClosedTabs(result, closedTabs));
    for (const [id, { ruleId }] of done) { // Switched off or deleted on another page meanwhile
      if (ruleId && !report.activeRuleIds.includes(ruleId)) done.delete(id);
    }
    render();
  } catch (error) {
    console.error('Failed to load the health report:', error);
    showNotification(t('dashboard_health_loadFailed'), 'error');
  }
}

/** A tab is closed later if its page asks "Leave site?". It is gone from the list once it is open again */
function updateClosedTabs(result, allClosed) {
  const closed = allClosed.filter(tab => result.closedAts.includes(tab.closedAt));
  const isClosed = new Set(closed.map(tab => tab.id));
  const shownIds = new Set(result.closedTabs.map(tab => tab.id));
  result.closedTabs = [
    ...result.closedTabs.filter(tab => tab.isOpen || isClosed.has(tab.id)),
    ...closed.filter(tab => !shownIds.has(tab.id))
  ];
}

function render() {
  const { tabs, windows, results } = report;
  const suggestions = getSuggestions();
  const hiddenCount = suggestions.filter(suggestion => suggestion.isHidden).length;
  const shown = suggestions.filter(suggestion => !suggestion.isHidden || isShowingHidden);

  const counts = [tPlural('dashboard_count_tabs', tabs), tPlural('dashboard_count_windows', windows)];
  const isTidy = suggestions.every(suggestion => suggestion.isHidden || done.has(suggestion.id));
  document.getElementById('healthIntro').textContent = t(isTidy ? 'dashboard_health_introTidy' : 'dashboard_health_intro', counts);

  const html = `
    ${shown.map(suggestion => renderSuggestion(suggestion)).join('')}
    ${hiddenCount > 0 ? `
      <button class="link-btn health-hidden" data-action="toggle-hidden">
        ${isShowingHidden ? t('dashboard_health_hideHidden') : escapeHtml(tPlural('dashboard_health_showHidden', hiddenCount))}
      </button>
    ` : ''}
  `;
  renderResults(results);
  if (html === shownHtml) return;
  shownHtml = html;

  const container = document.getElementById('healthReport');
  const focused = container.contains(document.activeElement) ? getFocusKey(document.activeElement) : null;
  container.innerHTML = html;
  if (focused) restoreFocus(container, focused);
}

/** Those that there are now, and those that the user has dealt with here, each in its place */
function getSuggestions() {
  const found = report.suggestions.filter(({ id }) => !done.has(id));
  const order = Object.keys(EFFECTS);
  return [...found, ...[...done.values()].map(({ suggestion }) => suggestion)].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

function getFocusKey(element) {
  return { id: element.closest('.health-card')?.dataset.id, row: element.closest('[data-tab]')?.dataset.tab, action: element.dataset.action };
}

/** The user goes on from the same place with the keyboard. If the button is gone, from the next one in its box */
function restoreFocus(container, { id, row, action }) {
  const card = [...container.querySelectorAll('.health-card')].find(element => element.dataset.id === id) ?? container;
  const area = [...card.querySelectorAll('[data-tab]')].find(element => element.dataset.tab === row) ?? card;
  const button = [`[data-action="${action}"]`, '.health-actions button', 'button']
    .map(selector => area.querySelector(`${selector}:not(:disabled)`)).find(Boolean);
  button?.focus({ preventScroll: true });
}

function renderSuggestion(suggestion) {
  const { id, tabs, groups = [], isHidden, isStored } = suggestion;
  const result = done.get(id);
  const groupCount = groups.reduce((sum, { windows }) => sum + windows, 0);
  const heading = tPlural(`dashboard_health_${id}`, tabs.length, tPlural('dashboard_health_groupCount', groupCount));
  const isOpen = openLists.has(id);
  const notes = result ? [] : [...EFFECTS[id](suggestion), ...(isStored ? [t('dashboard_health_storedOff')] : [])];

  return `
    <section class="health-card${result ? ' done' : ''}" data-id="${escapeHtml(id)}">
      <div class="health-card-main">
        <h2><span class="health-count">${tabs.length}</span> <span>${escapeHtml(heading)}</span></h2>
        <div class="health-text">
          <p class="health-rule"><strong>${t('dashboard_health_rule')}</strong> ${renderRule(suggestion, result)}</p>
          <p class="health-note">${escapeHtml(notes.join(' '))} ${renderListButton(suggestion, result, isOpen)}</p>
        </div>
        ${result ? renderDone(result) : `
          <div class="health-actions">
            <button class="btn btn-primary" data-action="turn-on">${t('dashboard_health_turnOn')}</button>
            <button class="btn btn-secondary" data-action="once"${tabs.length === 0 ? ' disabled' : ''}>${t('dashboard_health_once')}</button>
            ${isHidden
    ? `<button class="link-btn" data-action="unhide">${t('dashboard_health_suggestAgain')}</button>`
    : `<button class="link-btn" data-action="hide" title="${t('dashboard_health_hideTitle')}">${t('dashboard_health_hide')}</button>`}
          </div>
        `}
      </div>
      ${isOpen ? renderList(suggestion, result) : ''}
      ${result ? renderNext(result) : ''}
    </section>
  `;
}

/** What the rule does. The number of tabs in a tab limit can be changed right there */
function renderRule({ description, limit }, result) {
  if (limit === undefined || result) return escapeHtml(description);

  const place = '\n'; // Stands for the number in the text of the language
  const [before, ...after] = t('ruleTemplate_tabLimit_text', place).split(place);
  return `
    ${escapeHtml(before)}
    <span class="health-limit">
      <button class="btn-small" data-action="fewer" aria-label="${t('dashboard_health_fewer')}" ${limit <= LIMIT_STEP ? 'disabled' : ''}>−</button>
      <strong>${escapeHtml(limit)}</strong>
      <button class="btn-small" data-action="more" aria-label="${t('dashboard_health_more')}">+</button>
    </span>
    ${escapeHtml(after.join(''))}
  `;
}

function renderListButton({ id, tabs }, result, isOpen) {
  if (tabs.length === 0) return '';
  let label = result?.closedTabs.length > 0 ? t('dashboard_health_showClosed') : t('dashboard_health_show');
  if (isOpen) label = t('dashboard_health_hideList');
  return `<button class="link-btn" data-action="toggle-list" aria-expanded="${isOpen ? 'true' : 'false'}" aria-controls="health-list-${escapeHtml(id)}">${escapeHtml(label)}</button>`;
}

function renderList({ id, tabs, groups }, result) {
  let rows;
  if (groups) {
    rows = groups.map(group => `
      <li class="closed-tab">
        <img src="${escapeHtml(getFaviconUrl(group.url))}" class="tab-favicon" alt="">
        <span class="closed-tab-page"><span class="closed-tab-title">${escapeHtml(group.name)}</span></span>
        <span class="closed-tab-note">${escapeHtml(describeGroup(group))}</span>
      </li>
    `);
  } else if (result?.closedTabs.length > 0) {
    rows = result.closedTabs.map(tab => renderTab(tab, tab.id, tab.isOpen
      ? `<span class="closed-tab-open">${t(result.ruleId ? 'dashboard_health_openAgainRule' : 'dashboard_closed_openAgain')}</span>`
      : `<button class="btn-small" data-action="reopen">${t('dashboard_closed_reopen')}</button>`));
  } else {
    rows = tabs.map(tab => renderTab(tab, String(tab.id), `<span class="closed-tab-note">${escapeHtml(getNote(tab))}</span>`));
  }
  return `<ul class="closed-tabs health-list" id="health-list-${escapeHtml(id)}">${rows.join('')}</ul>`;
}

/** Such as "40 tabs · 4 windows": Chrome has groups in each window, so there are several with the same name */
function describeGroup({ tabs, windows }) {
  const counts = [tPlural('dashboard_count_tabs', tabs)];
  if (windows > 1) counts.push(tPlural('dashboard_count_windows', windows));
  return counts.join(' · ');
}

function renderTab({ title, url }, key, endHtml) {
  return `
    <li class="closed-tab" data-tab="${escapeHtml(key)}">
      <img src="${escapeHtml(getFaviconUrl(url))}" class="tab-favicon" alt="">
      <div class="closed-tab-page" title="${escapeHtml(url)}">
        <span class="closed-tab-title">${escapeHtml(title)}</span>
        <span class="closed-tab-site">${escapeHtml(extractDomain(url, { handleSpecialUrls: 'filter' })?.replace(/^www\./, '') ?? '')}</span>
      </div>
      ${endHtml}
    </li>
  `;
}

function getNote({ lastUsed, meeting }) {
  const notes = [];
  if (meeting) notes.push(t(meeting === 'app' ? 'dashboard_health_openedApp' : 'dashboard_rules_meeting_browser'));
  if (lastUsed) notes.push(t('dashboard_health_lastUsed', getTimeAgo(lastUsed)));
  return notes.join(' · ');
}

const describeDone = ({ actionCounts }) => getActivityText({ action: '', details: formatActionCounts(actionCounts) });

function renderDone(result) {
  // Suspended tabs load again by themselves. Only a rule can be taken back then
  const canUndo = result.ruleId || !Object.keys(result.actionCounts).every(action => action === 'suspend');
  return `
    <div class="health-actions health-done">
      <span class="health-status">✓ ${escapeHtml(result.ruleId ? t('dashboard_health_isOnNow') : describeDone(result))}</span>
      ${canUndo ? `<button class="btn btn-secondary" data-action="undo">${t('common_undo')}</button>` : ''}
    </div>
  `;
}

/** What the user can do next, below what was done */
function renderNext(result) {
  if (!result.ruleId) {
    return `
      <div class="health-next">
        <p>${t('dashboard_health_stay')}</p>
        <button class="btn btn-primary" data-action="turn-on">${t('dashboard_health_turnOn')}</button>
      </div>
    `;
  }
  const { actionCounts, suggestion } = result;
  let undoText = t('dashboard_health_undoRule');
  if (actionCounts.close || actionCounts['close-duplicates']) {
    const hasEmptyTabs = suggestion.tabs.some(tab => isEmptyPage(tab.url)); // They are not on the list of closed tabs
    undoText = t(hasEmptyTabs ? 'dashboard_health_undoClosedNotEmpty' : 'dashboard_health_undoClosed');
  }
  else if (actionCounts.snooze) undoText = t('dashboard_health_undoSnoozed');
  else if (actionCounts.group) undoText = t('dashboard_health_undoGrouped');
  return `
    <div class="health-next">
      <p><strong>${escapeHtml(Object.keys(actionCounts).length > 0 ? `${describeDone(result)}.` : t('dashboard_health_nothingYet'))}</strong> ${undoText}</p>
      <a href="#rules" class="link-btn">${t('dashboard_health_changeRule')}</a>
    </div>
  `;
}

/** What the rules did this week, next to the recent activity */
function renderResults(results) {
  const section = document.getElementById('rulesWeek');
  section.hidden = results.length === 0;

  const canReopen = ({ counts }) => counts.close || counts['close-duplicates'];
  const html = results.map(result => `
    <li>
      <span class="health-week-rule">${escapeHtml(result.name)}</span>
      <span class="closed-tab-note">${escapeHtml(formatActionCounts(result.counts))}</span>
      ${canReopen(result) ? `<a href="#closed" class="link-btn">${t('dashboard_health_reopen')}</a>` : ''}
    </li>
  `).join('');
  if (html === shownResultsHtml) return;
  shownResultsHtml = html;
  section.querySelector('ul').innerHTML = html;
}

/** Runs something that changes tabs or rules, tells the user if it fails, and shows how things are then */
async function run(action) {
  if (isBusy) return;
  isBusy = true;
  const container = document.getElementById('healthReport');
  container.setAttribute('aria-busy', 'true');
  try {
    await action();
  } catch (error) {
    console.error('A suggestion failed:', error);
    showNotification(t('dashboard_health_failed', error.message), 'error');
  } finally {
    isBusy = false;
    container.removeAttribute('aria-busy');
  }
  await loadHealthReport();
  onTabsChanged();
}

async function runSuggestion(id, keep) {
  const earlier = done.get(id); // Done once before. "Undo" is about both then
  const suggestion = earlier?.suggestion ?? report.suggestions.find(other => other.id === id);
  const { undoId, ruleId, closedAt, actionCounts } = await sendMessage({ action: 'runSuggestion', id, keep, tabLimit: suggestion.limit });

  const total = { ...earlier?.actionCounts };
  for (const [action, count] of Object.entries(actionCounts)) total[action] = (total[action] ?? 0) + count;

  done.set(id, {
    suggestion: { ...suggestion, isHidden: false },
    undoIds: [...earlier?.undoIds ?? [], undoId],
    ruleId: ruleId ?? null,
    actionCounts: total,
    closedAts: [...earlier?.closedAts ?? [], closedAt],
    closedTabs: earlier?.closedTabs ?? []
  });
}

async function undo(id) {
  const { success, message, type } = await takeBack(done.get(id).undoIds);
  if (success) done.delete(id);
  showNotification(message, type);
}

async function reopen(id, closedTabId) {
  const { reopened: [opened], failed: [failure] } = await sendMessage({ action: 'reopenClosedTabs', ids: [closedTabId] });
  if (failure) throw new Error(failure.error);
  if (opened) done.get(id).closedTabs.find(tab => tab.id === closedTabId).isOpen = true;
}

function toggle(set, value) {
  if (!set.delete(value)) set.add(value);
}

function attachListeners() {
  if (listenersAttached) return;
  listenersAttached = true;

  document.getElementById('healthReport').addEventListener('click', async (e) => {
    const button = e.target.closest('[data-action]');
    if (!button) return;
    const id = button.closest('.health-card')?.dataset.id;

    switch (button.dataset.action) {
    case 'turn-on':
      await run(() => runSuggestion(id, true));
      break;
    case 'once':
      await run(() => runSuggestion(id, false));
      break;
    case 'undo':
      await run(() => undo(id));
      break;
    case 'reopen':
      await run(() => reopen(id, button.closest('[data-tab]').dataset.tab));
      break;
    case 'hide':
    case 'unhide':
      await run(() => sendMessage({ action: 'hideSuggestion', id, hidden: button.dataset.action === 'hide' }));
      break;
    case 'fewer':
    case 'more':
      const limit = tabLimit ?? report.suggestions.find(suggestion => suggestion.id === id).limit; // Not the one that is shown: the user may click fast
      tabLimit = button.dataset.action === 'fewer' ? Math.max(LIMIT_STEP, limit - LIMIT_STEP) : limit + LIMIT_STEP;
      await loadHealthReport();
      break;
    case 'toggle-list':
      toggle(openLists, id);
      render();
      break;
    case 'toggle-hidden':
      isShowingHidden = !isShowingHidden;
      render();
      break;
    }
  });
}

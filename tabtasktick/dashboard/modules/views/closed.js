// Closed Tabs View Module
// Lists what TabTaskTick has closed, with the reason, and opens it again

import { showNotification } from '../core/shared-utils.js';
import { loadRulesView, openRuleModal } from './rules.js';
import { t, tPlural } from '../../../services/utils/i18n.js';
import { escapeHtml } from '../../../services/utils/html.js';
import { getFaviconUrl } from '../../../services/utils/favicon.js';
import { sendMessage } from '../../../services/utils/messages.js';
import { groupClosedTabs } from '../../../services/utils/closedTabGroups.js';
import { extractDomain } from '../../../services/utils/domainUtils.js';
import { formatDuration } from '../../../services/utils/duration.js';

const ROWS_SHOWN = 8; // Of each group, until the user asks for more
const MAX_WITHOUT_ASKING = 20; // Every tab loads its page
const HOUR_MS = 60 * 60 * 1000;

let closedTabs = [];
let ruleIds = new Set(); // Of the rules that still exist
let reopened = new Map(); // ID of each tab that was opened again since the user came to this page -> { closedTab, tabId }
let expandedGroups = new Set();
let shownHtml = null;
let listenersAttached = false;

/** When the user comes to the page */
export async function loadClosedView() {
  reopened = new Map();
  expandedGroups = new Set();
  attachListeners();
  await refreshClosedView();
}

/** Shows what was closed since the page was loaded. Tabs that were opened again stay in their place */
export async function refreshClosedView() {
  try {
    const [closed, rules, openTabs] = await Promise.all([
      sendMessage({ action: 'getClosedTabs' }),
      sendMessage({ action: 'getRules' }),
      chrome.tabs.query({})
    ]);
    const openIds = new Set(openTabs.map(tab => tab.id));
    reopened = new Map([...reopened].filter(([, { tabId }]) => openIds.has(tabId)));
    closedTabs = closed;
    ruleIds = new Set((rules || []).map(rule => rule.id));
    render();
  } catch (error) {
    console.error('Failed to load closed tabs:', error);
    showNotification(t('dashboard_closed_loadFailed'), 'error');
  }
}

/** The groups that the search shows, each with the rows that it shows */
function getShownGroups() {
  const query = document.getElementById('searchClosed').value.trim().toLowerCase();
  const stillClosed = closedTabs.filter(({ id }) => !reopened.has(id)); // They may have been loaded just before
  const all = [...stillClosed, ...[...reopened.values()].map(({ closedTab }) => closedTab)]
    .sort((a, b) => b.closedAt - a.closedAt || a.windowId - b.windowId || a.index - b.index);
  return groupClosedTabs(all)
    .map(group => ({ ...group, rows: group.rows.filter(({ tab }) => `${tab.title} ${tab.url}`.toLowerCase().includes(query)) }))
    .filter(group => group.rows.length > 0);
}

function render() {
  const groups = getShownGroups();
  document.getElementById('clearClosed').hidden = closedTabs.length === 0;

  const html = groups.length > 0 ? groups.map(group => renderGroup(group)).join('') : renderEmpty();
  if (html === shownHtml) return;
  shownHtml = html;

  const container = document.getElementById('closedContainer');
  const focusedRow = container.contains(document.activeElement) && document.activeElement.closest('.closed-tab');
  container.innerHTML = html;
  if (focusedRow) { // The user goes on from there with the keyboard
    [...container.querySelectorAll('.closed-tab')].find(row => row.dataset.ids === focusedRow.dataset.ids)?.querySelector('button').focus();
  }
}

function renderEmpty() {
  return closedTabs.length + reopened.size > 0
    ? `<div class="empty-state"><p>${t('dashboard_closed_noMatch')}</p></div>`
    : `
      <div class="empty-state">
        <h3>${t('dashboard_closed_emptyTitle')}</h3>
        <p>${t('dashboard_closed_emptyText')}</p>
      </div>
    `;
}

function renderGroup(group) {
  const { key, type, ruleId, isOneTime, rows } = group;
  const closedCount = getClosedIds(rows).length;
  const shownRows = expandedGroups.has(key) ? rows : rows.slice(0, ROWS_SHOWN);
  const canChangeRule = type === 'rule' && ruleIds.has(ruleId);

  return `
    <section class="closed-group" data-key="${escapeHtml(key)}">
      <div class="closed-group-header">
        <div class="closed-group-title">
          <h3>${escapeHtml(getReason(group))}</h3>
          <p>${escapeHtml(formatWhen(group))}</p>
        </div>
        ${canChangeRule ? `<button class="link-btn" data-action="change-rule">${t('dashboard_closed_changeRule')}</button>` : ''}
        ${closedCount > 1 ? `<button class="btn btn-secondary" data-action="reopen-all">${t('dashboard_closed_reopenAll')}</button>` : ''}
      </div>
      <ul class="closed-tabs">
        ${shownRows.map(row => renderRow(row, isOneTime)).join('')}
      </ul>
      ${rows.length > shownRows.length ? `
        <button class="link-btn closed-more" data-action="show-more">${tPlural('dashboard_closed_showMore', rows.length - shownRows.length)}</button>
      ` : ''}
    </section>
  `;
}

function renderRow({ ids, tab }, isOneTime) {
  const isOpen = ids.every(id => reopened.has(id));
  const unusedFor = tab.lastUsed ? tab.closedAt - tab.lastUsed : 0;

  const notes = [];
  if (ids.length > 1) notes.push(tPlural('dashboard_closed_copies', ids.length));
  else if (unusedFor >= HOUR_MS) notes.push(t('dashboard_closed_unused', formatDuration(unusedFor)));
  if (!isOneTime) notes.push(formatTime(tab.closedAt));

  return `
    <li class="closed-tab" data-ids="${escapeHtml(ids.join(' '))}">
      <img src="${escapeHtml(getFaviconUrl(tab.url))}" class="tab-favicon" alt="">
      <div class="closed-tab-page" title="${escapeHtml(tab.url)}">
        <span class="closed-tab-title">${escapeHtml(tab.title)}</span>
        <span class="closed-tab-site">${escapeHtml(extractDomain(tab.url).replace(/^www\./, ''))}</span>
      </div>
      ${isOpen
    ? `<span class="closed-tab-open">${t('dashboard_closed_openAgain')}</span>
      <button class="btn-small" data-action="go-to-tab">${t('dashboard_tabs_gotoTabTitle')}</button>`
    : `<span class="closed-tab-note">${escapeHtml(notes.join(' · '))}</span>
      <button class="btn-small" data-action="reopen">${t('dashboard_closed_reopen')}</button>`}
    </li>
  `;
}

const getClosedIds = rows => rows.flatMap(({ ids }) => ids).filter(id => !reopened.has(id));

function getReason({ type, ruleName, isWindow, isOneTime }) {
  if (type === 'rule') return t('dashboard_closed_byRule', ruleName);
  if (type === 'report') return t('dashboard_closed_byReport', ruleName);
  if (type === 'duplicates') return t('dashboard_closed_byDuplicates');
  if (type === 'import') return t('dashboard_closed_byImport');
  return isWindow && isOneTime ? t('dashboard_closed_byUserWindow') : t('dashboard_closed_byUser');
}

const formatTime = timestamp => new Date(timestamp).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

function formatWhen({ closedAt, isOneTime, rows }) {
  const date = new Date(closedAt);
  const now = new Date();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);

  let day = date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  if (date.toDateString() === now.toDateString()) day = t('dashboard_history_today');
  else if (date.toDateString() === yesterday.toDateString()) day = t('dashboard_history_yesterday');

  const count = rows.reduce((sum, { ids }) => sum + ids.length, 0);
  return [isOneTime ? `${day}, ${formatTime(closedAt)}` : day, tPlural('dashboard_count_tabs', count)].join(' · ');
}

async function reopen(ids) {
  if (ids.length === 0) return;
  if (ids.length > MAX_WITHOUT_ASKING && !confirm(tPlural('dashboard_closed_confirmReopen', ids.length))) return;

  try {
    const { reopened: opened, failed } = await sendMessage({ action: 'reopenClosedTabs', ids });
    for (const { id, tabId } of opened) {
      reopened.set(id, { closedTab: closedTabs.find(closedTab => closedTab.id === id), tabId });
    }
    if (failed.length > 0) {
      showNotification(tPlural('dashboard_closed_failed', failed.length, failed[0].error), 'warning');
    } else if (opened.length > 0) { // Not after a double click
      showNotification(tPlural('dashboard_closed_reopened', opened.length), 'success');
    }
  } catch (error) {
    console.error('Failed to reopen tabs:', error);
    showNotification(tPlural('dashboard_closed_failed', ids.length, error.message), 'error');
  }
  await refreshClosedView();
}

async function goToTab(tabId) {
  try {
    await sendMessage({ action: 'focusTab', tabId });
  } catch (error) {
    console.error('Failed to go to a tab:', error);
    await refreshClosedView(); // It was closed meanwhile
  }
}

/** Opens the rule on top of this page, as it is now */
async function changeRule(ruleId) {
  await loadRulesView(); // Has the listeners of the editor
  const rules = await sendMessage({ action: 'getRules' });
  const rule = rules?.find(({ id }) => id === ruleId);
  if (rule) openRuleModal(rule);
  else await refreshClosedView(); // It was deleted meanwhile
}

async function clearList() {
  if (!confirm(t('dashboard_closed_confirmClear'))) return;
  try {
    await sendMessage({ action: 'clearClosedTabs' });
    reopened = new Map();
    await refreshClosedView();
    showNotification(t('dashboard_closed_cleared'), 'success');
  } catch (error) {
    console.error('Failed to clear the closed tabs:', error);
    showNotification(t('dashboard_closed_clearFailed'), 'error');
  }
}

function attachListeners() {
  if (listenersAttached) return;
  listenersAttached = true;

  document.getElementById('searchClosed').addEventListener('input', render);
  document.getElementById('clearClosed').addEventListener('click', clearList);

  document.getElementById('closedContainer').addEventListener('click', async (e) => {
    const button = e.target.closest('[data-action]');
    if (!button) return;
    const { key } = button.closest('.closed-group').dataset;
    const group = getShownGroups().find(shown => shown.key === key);
    const ids = button.closest('.closed-tab')?.dataset.ids.split(' ');

    switch (button.dataset.action) {
    case 'reopen':
    case 'reopen-all':
      await reopen(ids ?? getClosedIds(group.rows));
      break;
    case 'go-to-tab':
      await goToTab(reopened.get(ids[0]).tabId);
      break;
    case 'show-more':
      expandedGroups.add(key);
      render();
      break;
    case 'change-rule':
      await changeRule(group.ruleId);
      break;
    }
  });
}

// What was closed, in the popup: by rules today, and by "Close Duplicates" just now. Both can be opened again

import { t, tPlural } from '../services/utils/i18n.js';
import { escapeHtml } from '../services/utils/html.js';
import { getFaviconUrl } from '../services/utils/favicon.js';
import { sendMessage } from '../services/utils/messages.js';
import { listClosedPages } from '../services/utils/closedTabGroups.js';
import { reopenTabs } from '../services/utils/reopenTabs.js';
import { extractDomain } from '../services/utils/domainUtils.js';

const ROWS_SHOWN = 3; // The dashboard has the others

let closedToday = [];
let closedDuplicates = [];
let duplicatesText = ''; // What the user is told about the duplicates
let duplicatesClosedAt; // When they were closed. Undefined if they are not on the list of closed tabs
const reopened = new Map(); // ID of each tab that was opened again here -> { closedTab, tabId }

let showNotification, onReopened;

/**
 * Call this once, when the popup is opened.
 *
 * @param {Object} options
 * @param {function(string, string): void} options.showNotification - Tells the user something
 * @param {function(): void} options.showAll - Opens the page with all closed tabs
 * @param {function(): void} options.onReopened - Called when tabs were opened again
 */
export function initializeClosedTabs(options) {
  ({ showNotification, onReopened } = options);
  document.getElementById('showAllClosed').addEventListener('click', options.showAll);
  document.getElementById('reopenDuplicates').addEventListener('click', async () => {
    await loadClosedDuplicates(); // Chrome may have reported the last ones only now
    await reopen(getClosedIds(closedDuplicates));
  });
  document.getElementById('showClosedDuplicates').addEventListener('click', async () => {
    const list = document.getElementById('closedDuplicatesList');
    list.hidden = !list.hidden;
    await loadClosedDuplicates();
  });
  for (const id of ['closedTodayList', 'closedDuplicatesList']) {
    document.getElementById(id).addEventListener('click', handleRowClick);
  }
}

/** Shows what rules have closed since midnight */
export async function loadClosedToday() {
  try {
    const since = new Date().setHours(0, 0, 0, 0);
    const [closedTabs, openTabs] = await Promise.all([
      sendMessage({ action: 'getClosedTabs', since }),
      chrome.tabs.query({})
    ]);
    closedToday = closedTabs.filter(({ closedBy }) => closedBy.type === 'rule');
    for (const [id, { tabId }] of reopened) {
      if (!openTabs.some(tab => tab.id === tabId)) reopened.delete(id); // The user has closed it
    }
    render();
  } catch (error) {
    console.error('Failed to load the closed tabs:', error);
  }
}

/**
 * Says what "Close Duplicates" has closed, and offers to open it again.
 *
 * @param {number} count - How many tabs
 * @param {number} [closedAt] - Their `closedAt` on the list of closed tabs
 */
export async function showClosedDuplicates(count, closedAt) {
  duplicatesText = count > 0 ? tPlural('popup_notify_closedDuplicates', count) : '';
  duplicatesClosedAt = closedAt;
  document.getElementById('closedDuplicatesList').hidden = true;
  await loadClosedDuplicates();
  document.getElementById('closedDuplicates').scrollIntoView({ block: 'nearest' });
}

async function loadClosedDuplicates() {
  try {
    const closedTabs = duplicatesClosedAt ? await sendMessage({ action: 'getClosedTabs', since: duplicatesClosedAt }) : [];
    closedDuplicates = closedTabs.filter(({ closedAt }) => closedAt === duplicatesClosedAt);
  } catch (error) {
    console.error('Failed to load the closed duplicates:', error);
  }
  render();
}

const getClosedIds = closedTabs => closedTabs.map(({ id }) => id).filter(id => !reopened.has(id));

/** The rows of a list. Tabs that were opened again are no longer on the list, and stay in their place here */
function getRows(closedTabs, belongs) {
  const openAgain = [...reopened.values()].map(({ closedTab }) => closedTab).filter(belongs);
  const stillClosed = closedTabs.filter(({ id }) => !reopened.has(id)); // They may have been loaded just before
  return listClosedPages([...stillClosed, ...openAgain].sort((a, b) => b.closedAt - a.closedAt || a.windowId - b.windowId || a.index - b.index));
}

function render() {
  const today = getRows(closedToday, ({ closedBy }) => closedBy.type === 'rule').slice(0, ROWS_SHOWN);
  document.getElementById('closedTodaySection').hidden = today.length === 0;
  showRows('closedTodayList', today, ({ closedBy }) => closedBy.ruleName);

  const duplicates = getRows(closedDuplicates, ({ closedAt }) => closedAt === duplicatesClosedAt);
  const isListShown = !document.getElementById('closedDuplicatesList').hidden;
  const showButton = document.getElementById('showClosedDuplicates');
  document.getElementById('closedDuplicates').hidden = duplicatesText === '';
  document.getElementById('closedDuplicatesText').textContent = duplicatesText;
  document.getElementById('reopenDuplicates').hidden = getClosedIds(closedDuplicates).length === 0;
  showButton.hidden = duplicates.length === 0;
  showButton.textContent = isListShown ? t('popup_closedDuplicates_hide') : t('popup_closedDuplicates_show');
  showButton.setAttribute('aria-expanded', String(isListShown));
  showRows('closedDuplicatesList', duplicates, ({ url }) => extractDomain(url).replace(/^www\./, ''));
}

/** Shows the rows, but only if something has changed: the user may be about to click one */
function showRows(listId, rows, getNote) {
  const list = document.getElementById(listId);
  const html = rows.map(row => renderRow(row, getNote(row.tab))).join('');
  if (list.dataset.shown === html) return;
  list.dataset.shown = html;

  const focusedIds = list.contains(document.activeElement) && document.activeElement.closest('li').dataset.ids;
  list.innerHTML = html;
  if (focusedIds) [...list.children].find(row => row.dataset.ids === focusedIds)?.querySelector('button').focus();
}

function renderRow({ ids, tab }, note) {
  const isOpen = ids.every(id => reopened.has(id));
  const notes = [note, ids.length > 1 && tPlural('dashboard_closed_copies', ids.length)].filter(Boolean);
  return `
    <li class="closed-page" data-ids="${escapeHtml(ids.join(' '))}">
      <img src="${escapeHtml(getFaviconUrl(tab.url))}" alt="">
      <div class="closed-page-text" title="${escapeHtml(tab.url)}">
        <span class="closed-page-title">${escapeHtml(tab.title)}</span>
        ${isOpen
    ? `<span class="closed-page-open">${t('dashboard_closed_openAgain')}</span>`
    : `<span class="closed-page-note">${escapeHtml(notes.join(' · '))}</span>`}
      </div>
      <button class="manage-link" data-action="${isOpen ? 'go-to-tab' : 'reopen'}">${isOpen ? t('dashboard_tabs_gotoTabTitle') : t('dashboard_closed_reopen')}</button>
    </li>
  `;
}

async function handleRowClick(event) {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const ids = button.closest('li').dataset.ids.split(' ');

  if (button.dataset.action === 'reopen') {
    await reopen(ids.filter(id => !reopened.has(id)));
    return;
  }
  try {
    await sendMessage({ action: 'focusTab', tabId: reopened.get(ids[0]).tabId });
    window.close();
  } catch (error) {
    console.error('Failed to go to a tab:', error);
    await loadClosedToday(); // It was closed meanwhile
  }
}

async function reopen(ids) {
  const known = [...closedToday, ...closedDuplicates];
  const { reopened: opened, message, type } = await reopenTabs(ids);
  for (const { id, tabId } of opened) reopened.set(id, { closedTab: known.find(closedTab => closedTab.id === id), tabId });

  const isDuplicate = ({ id }) => reopened.get(id).closedTab.closedAt === duplicatesClosedAt;
  if (opened.some(isDuplicate) && getClosedIds(closedDuplicates).length === 0) {
    // All of them are back, also those that were opened one by one: they are no longer closed, as the box said
    duplicatesText = tPlural('dashboard_closed_reopened', [...reopened.keys()].filter(id => isDuplicate({ id })).length);
    const reopenAll = document.getElementById('reopenDuplicates'); // It is about to disappear
    if (document.activeElement === reopenAll) document.getElementById('showClosedDuplicates').focus();
  } else if (message) {
    showNotification(message, type);
  }
  render();
  if (opened.length > 0) onReopened();
}

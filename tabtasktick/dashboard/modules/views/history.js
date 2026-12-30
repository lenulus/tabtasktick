// History View Module
// Handles the tab history timeline view

import { showNotification } from '../core/shared-utils.js';
import { t, tPlural } from '../../../services/utils/i18n.js';
import { getActivityText } from '../../../services/utils/activityFormatter.js';
import { escapeHtml, safeColor } from '../../../services/utils/html.js';
import { sendMessage } from '../../../services/utils/messages.js';

export async function loadHistoryView() {
  // Set up event listeners (only once)
  setupHistoryEventListeners();

  // Get real activity log from background
  const allActivities = await sendMessage({ action: 'getActivityLog' }) || [];

  // Only the chosen day, if there is one. The field holds a date such as "2030-05-17"
  const chosenDay = document.getElementById('historyDate').value;
  const dayStart = new Date(`${chosenDay}T00:00`);
  const activities = chosenDay
    ? allActivities.filter(activity => new Date(activity.timestamp).toDateString() === dayStart.toDateString())
    : allActivities;

  // Group activities by date
  const groupedHistory = {};
  const todayStart = new Date().setHours(0, 0, 0, 0);
  const yesterdayStart = todayStart - 86400000;
  const weekAgo = todayStart - 7 * 86400000;
  
  activities.forEach(activity => {
    let dateKey;
    
    if (activity.timestamp >= todayStart) {
      dateKey = t('dashboard_history_today');
    } else if (activity.timestamp >= yesterdayStart) {
      dateKey = t('dashboard_history_yesterday');
    } else if (activity.timestamp >= weekAgo) {
      const daysAgo = Math.floor((todayStart - activity.timestamp) / 86400000);
      dateKey = tPlural('dashboard_history_daysAgo', daysAgo);
    } else {
      const date = new Date(activity.timestamp);
      dateKey = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    }
    
    if (!groupedHistory[dateKey]) {
      groupedHistory[dateKey] = [];
    }
    
    groupedHistory[dateKey].push({
      action: activity.action,
      description: getActivityText(activity),
      timestamp: activity.timestamp,
      source: activity.source,
      color: activity.color,
      icon: activity.icon
    });
  });
  
  // Convert to array format for rendering
  const historyArray = Object.entries(groupedHistory).map(([date, items]) => ({
    date,
    items,
    sortKey: items[0]?.timestamp || 0
  }));
  
  // Sort by most recent date first
  historyArray.sort((a, b) => b.sortKey - a.sortKey);
  
  renderHistory(historyArray, Boolean(chosenDay));
}

function renderHistory(history, isFiltered) {
  const container = document.getElementById('historyContainer');
  container.innerHTML = '';
  
  if (history.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <h3>${t('dashboard_history_emptyTitle')}</h3>
        <p>${isFiltered ? t('dashboard_history_emptyDay') : t('dashboard_history_emptyText')}</p>
      </div>
    `;
    return;
  }
  
  history.forEach(day => {
    const dayCard = document.createElement('div');
    dayCard.className = 'history-day';
    
    const dayHeader = document.createElement('h3');
    dayHeader.textContent = day.date;
    dayCard.appendChild(dayHeader);
    
    const itemsContainer = document.createElement('div');
    itemsContainer.className = 'history-items';
    
    day.items.forEach(item => {
      const historyItem = document.createElement('div');
      historyItem.className = 'history-item';
      
      const badge = item.source === 'auto' ? `<span class="source-badge auto">${t('dashboard_history_badgeAuto')}</span>` :
        item.action === 'rule' ? `<span class="source-badge rule">${t('dashboard_history_badgeRule')}</span>` : '';
      
      historyItem.innerHTML = `
        <div class="history-icon" style="color: ${safeColor(item.color, '#666')};">
          ${escapeHtml(item.icon || '📌')}
        </div>
        <div class="history-content">
          <div class="history-action">
            ${escapeHtml(item.description)}
            ${badge}
          </div>
          <div class="history-time">${new Date(item.timestamp).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit'
  })}</div>
        </div>
      `;
      
      itemsContainer.appendChild(historyItem);
    });
    
    dayCard.appendChild(itemsContainer);
    container.appendChild(dayCard);
  });
}

// Track if event listeners are already set up
let listenersInitialized = false;

function setupHistoryEventListeners() {
  if (listenersInitialized) return;

  document.getElementById('clearHistory').addEventListener('click', handleClearHistory);
  document.getElementById('historyDate').addEventListener('change', loadHistoryView);

  listenersInitialized = true;
}

async function handleClearHistory() {
  if (!confirm(t('dashboard_history_confirmClear'))) {
    return;
  }

  try {
    await sendMessage({ action: 'clearActivityLog' });
    await loadHistoryView();
    showNotification(t('dashboard_history_cleared'), 'success');
  } catch (error) {
    console.error('Failed to clear history:', error);
    alert(t('dashboard_history_clearFailed'));
  }
}

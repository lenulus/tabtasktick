// Overview View Module
// Handles the main dashboard overview with statistics and charts

import { loadHealthReport } from './health-report.js';
import { getTimeAgo } from '../core/utils.js';
import state from '../core/state.js';
import { t, tPlural } from '../../../services/utils/i18n.js';
import { getActivityText } from '../../../services/utils/activityFormatter.js';
import { escapeHtml } from '../../../services/utils/html.js';
import { formatDuration } from '../../../services/utils/duration.js';
import { sendMessage } from '../../../services/utils/messages.js';

// Store chart instances globally to ensure proper cleanup
const chartInstances = {
  activity: null,
  domains: null
};

/** Charts are drawn on a canvas, which does not know the names in components/theme.css */
function getThemeColor(name) {
  const probe = document.createElement('span');
  probe.style.color = `var(--${name})`;
  document.body.append(probe);
  const { color } = window.getComputedStyle(probe);
  probe.remove();
  return color;
}

/** Texts and lines of all charts, also of those that are shown already */
function applyThemeToCharts() {
  const textColor = getThemeColor('text-neutral-secondary');
  const lineColor = getThemeColor('border-neutral');
  Chart.defaults.color = textColor;
  Chart.defaults.borderColor = lineColor;

  Object.values(chartInstances).filter(Boolean).forEach(chart => {
    // An axis has copied the defaults when the chart was created
    Object.values(chart.config.options.scales).forEach(scale => {
      scale.ticks.color = textColor;
      scale.grid.color = lineColor;
    });
    chart.update('none');
  });
}

document.addEventListener('themechange', applyThemeToCharts);
applyThemeToCharts();

// Cleanup function to destroy all charts
export function cleanupCharts() {
  Object.keys(chartInstances).forEach(key => {
    if (chartInstances[key]) {
      try {
        chartInstances[key].destroy();
        chartInstances[key] = null;
      } catch (e) {
        console.error(`Error destroying ${key} chart:`, e);
      }
    }
  });
}

export async function loadOverviewData(filter = null) {
  console.log('Loading overview data...', filter ? `with filter: ${filter}` : '');
  loadHealthReport(loadNumbers); // Tells the user itself if it fails
  await loadNumbers();
}

/** Everything below the health report */
async function loadNumbers() {
  try {
    const startTime = Date.now();
    const stats = await sendMessage({ action: 'getStatistics' });
    console.log(`Data fetched in ${Date.now() - startTime}ms`);

    // Update stat cards
    document.getElementById('statTotalTabs').textContent = stats.totalTabs;
    document.getElementById('statSnoozed').textContent = stats.snoozedTabs;
    await updateStatDetails();

    // Update duplicates count (already in stats from getStatistics)
    document.getElementById('statDuplicates').textContent = stats.duplicates || 0;
    if (stats.duplicates > 0) {
      document.getElementById('statDuplicatesInfo').textContent = t('dashboard_overview_clickToCleanup');
    } else {
      document.getElementById('statDuplicatesInfo').textContent = t('dashboard_overview_noneFound');
    }
    
    // Update charts with sample data
    console.log('Calling chart updates...');
    updateActivityChart();
    updateDomainsChart(stats.topDomains);
    console.log('Chart updates called');
    
    // Update recent activity
    await updateRecentActivity();
    
  } catch (error) {
    console.error('Failed to load overview data:', error);
  }
}

/** Shows what the cards say about tabs opened today, collapsed groups and the next snoozed tab */
async function updateStatDetails() {
  const [groups, snoozedTabs, { tabHistory = [] }] = await Promise.all([
    chrome.tabGroups.query({}),
    sendMessage({ action: 'getSnoozedTabs' }),
    chrome.storage.local.get('tabHistory')
  ]);

  const today = new Date().setHours(0, 0, 0, 0);
  const openedToday = tabHistory.filter(entry => entry.action === 'opened' && entry.timestamp >= today).length;
  document.getElementById('statTabsChange').textContent = tPlural('dashboard_overview_openedToday', openedToday);

  document.getElementById('statGroups').textContent = groups.length;
  document.getElementById('statGroupsInfo').textContent =
    tPlural('dashboard_overview_groupsCollapsed', groups.filter(group => group.collapsed).length);

  const nextWake = Math.min(...snoozedTabs.map(tab => tab.snoozeUntil));
  document.getElementById('statNextWake').textContent = snoozedTabs.length > 0
    ? t('dashboard_overview_nextIn', formatDuration(nextWake - Date.now()))
    : t('dashboard_overview_noneScheduled');
}


export async function updateRecentActivity(filter = 'all') {
  // Get real activity log from background
  const response = await sendMessage({ action: 'getActivityLog' });
  
  // Handle both old and new response formats
  const activities = response.activityLog || response || [];
  
  // Filter activities if needed
  let filteredActivities = Array.isArray(activities) ? activities : [];
  if (filter === 'rule') { // Whether they ran by themselves or by hand
    filteredActivities = filteredActivities.filter(a => a.action === 'rule');
  } else if (filter !== 'all') {
    filteredActivities = filteredActivities.filter(a => a.source === filter);
  }
  
  // Take only the most recent 5 activities
  const recentActivities = filteredActivities.slice(0, 5);
  
  // Format activities for display
  const formattedActivities = recentActivities.map(activity => ({
    icon: activity.icon,
    text: getActivityText(activity),
    time: getTimeAgo(activity.timestamp),
    source: activity.source
  }));
  
  const container = document.getElementById('recentActivity');
  container.innerHTML = '';
  
  // Add filter buttons if not present
  const activitySection = container.closest('.activity-section');
  if (!activitySection || !activitySection.querySelector('#activityFilter')) {
    const filterContainer = document.createElement('div');
    filterContainer.id = 'activityFilter';
    filterContainer.style.cssText = 'display: flex; gap: 8px; margin-bottom: 12px;';
    filterContainer.innerHTML = `
      <button class="activity-filter-btn ${filter === 'all' ? 'active' : ''}" data-filter="all">${t('dashboard_overview_filterAll')}</button>
      <button class="activity-filter-btn ${filter === 'manual' ? 'active' : ''}" data-filter="manual">${t('dashboard_overview_filterManual')}</button>
      <button class="activity-filter-btn ${filter === 'auto' ? 'active' : ''}" data-filter="auto">${t('dashboard_overview_filterAuto')}</button>
      <button class="activity-filter-btn ${filter === 'rule' ? 'active' : ''}" data-filter="rule">${t('dashboard_overview_filterRules')}</button>
    `;
    
    // Add event listeners for filter buttons
    filterContainer.addEventListener('click', (e) => {
      if (e.target.classList.contains('activity-filter-btn')) {
        updateRecentActivity(e.target.dataset.filter);
      }
    });
    
    // Insert after the section title
    const sectionTitle = activitySection?.querySelector('h3');
    if (sectionTitle) {
      sectionTitle.after(filterContainer);
    }
  } else {
    // Update active state of filter buttons
    document.querySelectorAll('.activity-filter-btn').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.filter === filter);
    });
  }
  
  if (formattedActivities.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="padding: 20px;">
        <p style="margin: 0; color: var(--text-secondary); text-align: center;">${t('dashboard_overview_noActivity')}</p>
      </div>
    `;
    return;
  }
  
  formattedActivities.forEach(activity => {
    const item = document.createElement('div');
    item.className = 'activity-item';
    item.innerHTML = `
      <div class="activity-icon" style="background: var(--bg-hover); color: var(--text-secondary);">
        ${escapeHtml(activity.icon || '📌')}
      </div>
      <div class="activity-content">
        <div>${escapeHtml(activity.text)}</div>
        <div class="activity-time">${escapeHtml(activity.time)}</div>
      </div>
    `;
    container.appendChild(item);
  });
}


// ============================================================================
// Chart Functions
// ============================================================================

// Chart instances are now stored in state.charts.activityChart and state.charts.domainsChart

export function updateActivityChart() {
  const ctx = document.getElementById('activityChart');
  if (!ctx) return;

  // Destroy existing chart if it exists
  if (chartInstances.activity) {
    try {
      chartInstances.activity.destroy();
      chartInstances.activity = null;
    } catch (e) {
      console.error('Error destroying activity chart:', e);
    }
  }

  // Get activity data from storage or background
  chrome.storage.local.get(['tabHistory'], (result) => {
    const history = result.tabHistory || [];
    const last7Days = getActivityDataForLast7Days(history);

    // Create new chart
    chartInstances.activity = new Chart(ctx, {
      type: 'line',
      data: {
        labels: last7Days.labels,
        datasets: [{
          label: t('dashboard_overview_chartTabsOpened'),
          data: last7Days.opened,
          borderColor: getThemeColor('chart-opened'),
          backgroundColor: getThemeColor('chart-opened-fill'),
          tension: 0.4
        }, {
          label: t('dashboard_overview_chartTabsClosed'),
          data: last7Days.closed,
          borderColor: getThemeColor('chart-closed'),
          backgroundColor: getThemeColor('chart-closed-fill'),
          tension: 0.4
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            position: 'bottom'
          }
        },
        scales: {
          y: {
            beginAtZero: true
          }
        }
      }
    });
  });
}

function getActivityDataForLast7Days(history) {
  const days = [];
  const opened = [];
  const closed = [];
  const now = new Date();

  for (let i = 6; i >= 0; i--) {
    const date = new Date(now);
    date.setDate(date.getDate() - i);
    date.setHours(0, 0, 0, 0);
    const nextDate = new Date(date);
    nextDate.setDate(nextDate.getDate() + 1);

    const dayName = date.toLocaleDateString(undefined, { weekday: 'short' });
    days.push(dayName);

    // Count activities for this day
    const dayActivities = history.filter(h => {
      const actDate = new Date(h.timestamp);
      return actDate >= date && actDate < nextDate;
    });

    opened.push(dayActivities.filter(a => a.action === 'opened').length);
    closed.push(dayActivities.filter(a => a.action === 'closed').length);
  }

  return {
    labels: days,
    opened,
    closed
  };
}

export function updateDomainsChart(topDomains) {
  const ctx = document.getElementById('domainsChart');
  if (!ctx) return;

  // Destroy existing chart if it exists
  if (chartInstances.domains) {
    try {
      chartInstances.domains.destroy();
      chartInstances.domains = null;
    } catch (e) {
      console.error('Error destroying domains chart:', e);
    }
  }

  // For example if only the dashboard is open
  document.getElementById('domainsEmpty').hidden = topDomains.length > 0;
  if (topDomains.length === 0) return;

  // Create new chart
  chartInstances.domains = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: topDomains.map(d => d.domain),
      datasets: [{
        data: topDomains.map(d => d.count),
        backgroundColor: ['chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5'].map(getThemeColor),
        borderWidth: 0
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'bottom'
        }
      }
    }
  });
}

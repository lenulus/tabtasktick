/**
 * Core utility functions for TabMaster Pro
 */

import { t } from '../../../services/utils/i18n.js';

/**
 * What is shown as the website of a tab
 * @param {string} url
 * @returns {string} For example "www.example.com", or "" for a tab that has no address yet. Pages
 *   of extensions have an internal ID there, so they show the name instead
 */
export function getWebsiteName(url) {
  if (!url?.startsWith('chrome-extension:')) return URL.canParse(url) ? new URL(url).hostname : '';
  return url.startsWith(chrome.runtime.getURL('')) ? 'TabTaskTick' : t('dashboard_tabs_extensionPage');
}

/**
 * Debounce function to limit execution rate
 * @param {Function} func - Function to debounce
 * @param {number} wait - Wait time in milliseconds
 * @returns {Function} Debounced function
 */
export function debounce(func, wait) {
  let timeout;
  return function executedFunction(...args) {
    const later = () => {
      clearTimeout(timeout);
      func(...args);
    };
    clearTimeout(timeout);
    timeout = setTimeout(later, wait);
  };
}

/**
 * Get human-readable time ago string
 * @param {number} timestamp - Timestamp in milliseconds
 * @returns {string} Time ago string
 */
export function getTimeAgo(timestamp) {
  const now = Date.now();
  const diff = now - timestamp;
  
  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  
  if (minutes < 1) return t('dashboard_time_justNow');
  if (minutes < 60) return t('dashboard_time_minutesAgo', [String(minutes)]);
  if (hours < 24) return t('dashboard_time_hoursAgo', [String(hours)]);
  if (days < 7) return t('dashboard_time_daysAgo', [String(days)]);
  return new Date(timestamp).toLocaleDateString();
}

/** Colors of priorities and states of tasks (see components/theme.css) */
export const PRIORITY_COLORS = {
  critical: 'var(--priority-critical)',
  high: 'var(--priority-high)',
  medium: 'var(--priority-medium)',
  low: 'var(--priority-low)'
};

export const STATUS_COLORS = {
  open: 'var(--status-open)',
  active: 'var(--status-active)',
  fixed: 'var(--status-fixed)',
  abandoned: 'var(--status-abandoned)'
};

/**
 * Get Chrome group color as hex
 * @param {string} chromeColor - Chrome color name
 * @returns {string} Hex color
 */
export function getGroupColor(chromeColor) {
  const colors = {
    'grey': '#5f6368',
    'blue': '#1a73e8',
    'red': '#d93025',
    'yellow': '#f9ab00',
    'green': '#188038',
    'pink': '#e91e63',
    'purple': '#9c27b0',
    'cyan': '#00acc1',
    'orange': '#ff6d00'
  };
  return colors[chromeColor] || '#5f6368';
}

/**
 * Get tab state description
 * @param {Object} tab - Chrome tab object
 * @returns {string} Tab state
 */
export function getTabState(tab) {
  if (tab.discarded) return t('dashboard_tabState_suspended');
  if (tab.active) return t('dashboard_tabState_active');
  if (tab.audible) return t('dashboard_tabState_playing');
  if (tab.pinned) return t('dashboard_tabState_pinned');
  return t('dashboard_tabState_loaded');
}

/**
 * Get last access text for tab
 * @param {Object} tab - Tab object with lastAccessed property
 * @returns {string} Last access text
 */
export function getLastAccessText(tab) {
  if (tab.active) return t('dashboard_time_now');
  if (!tab.lastAccessed) return t('dashboard_time_unknown');

  const now = Date.now();
  const diff = now - tab.lastAccessed;
  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);

  if (minutes < 1) return t('dashboard_time_justNow');
  if (minutes < 60) return t('dashboard_time_minutesAgo', [String(minutes)]);
  if (hours < 24) return t('dashboard_time_hoursAgo', [String(hours)]);
  return t('dashboard_time_daysAgo', [String(days)]);
}


/**
 * Generate color using HSL for even distribution
 * @param {number} index - Item index
 * @param {number} total - Total items
 * @returns {string} HSL color string
 */
export function generateWindowColor(index, total) {
  const hue = (index * 360 / Math.max(8, total)) % 360;
  const saturation = 60 + (index % 3) * 15; // Vary saturation between 60-90%
  const lightness = 50 + (index % 2) * 10; // Vary lightness between 50-60%
  return `hsl(${hue}, ${saturation}%, ${lightness}%)`;
}

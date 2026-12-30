/**
 * What a list of snoozed tabs looks like: snoozed windows in one piece, in the order in which they
 * wake, under "Today", "Tomorrow" and so on. The popup and the dashboard both show it.
 */

import { t } from './i18n.js';

const HOUR_MS = 60 * 60 * 1000;

const getWakeTime = item => item.snoozeUntil || item.wakeTime || 0; // Early versions stored `wakeTime`

/** Start of a day, counted from today. Days can have 23 or 25 hours */
function getStartOfDay(now, daysFromToday) {
  const date = new Date(now);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + daysFromToday).getTime();
}

/** Puts the tabs of each snoozed window together */
function joinWindows(snoozedTabs) {
  const windows = new Map();
  const items = [];
  for (const tab of snoozedTabs) {
    if (!tab.windowSnoozeId) {
      items.push(tab);
    } else if (windows.has(tab.windowSnoozeId)) {
      windows.get(tab.windowSnoozeId).tabs.push(tab);
    } else {
      const item = {
        isWindowSnooze: true,
        windowSnoozeId: tab.windowSnoozeId,
        snoozeUntil: getWakeTime(tab), // The same for all tabs of a window
        tabs: [tab]
      };
      windows.set(tab.windowSnoozeId, item);
      items.push(item);
    }
  }
  return items;
}

/**
 * @param {Array} snoozedTabs - From SnoozeService.getSnoozedTabs
 * @param {number} [now]
 * @returns {{title: string, items: Object[]}[]} Without empty periods. An item is a snoozed tab, or
 *   `{ isWindowSnooze: true, windowSnoozeId, snoozeUntil, tabs }`
 */
export function groupSnoozedByPeriod(snoozedTabs, now = Date.now()) {
  const periods = [
    { title: t('dashboard_snoozed_within1Hour'), end: now + HOUR_MS + 1 },
    { title: t('dashboard_snoozed_today'), end: getStartOfDay(now, 1) },
    { title: t('dashboard_snoozed_tomorrow'), end: getStartOfDay(now, 2) },
    { title: t('dashboard_snoozed_next7Days'), end: getStartOfDay(now, 8) },
    { title: t('dashboard_snoozed_later'), end: Infinity }
  ];

  const items = joinWindows(snoozedTabs).sort((a, b) => getWakeTime(a) - getWakeTime(b));
  return periods
    .map(({ title }) => ({
      title,
      items: items.filter(item => periods.find(({ end }) => getWakeTime(item) < end).title === title)
    }))
    .filter(period => period.items.length > 0);
}

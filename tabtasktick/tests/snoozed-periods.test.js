/**
 * The list of snoozed tabs in the popup and on the dashboard: by calendar day, the next one first.
 */

import { groupSnoozedByPeriod } from '../services/utils/snoozedPeriods.js';

const at = (day, hours, minutes = 0) => new Date(2030, 4, day, hours, minutes).getTime(); // In May 2030
const tab = (id, snoozeUntil, more = {}) => ({ id, snoozeUntil, ...more });
const show = (tabs, now) => groupSnoozedByPeriod(tabs, now)
  .map(({ title, items }) => `${title}: ${items.map(item => item.id ?? item.windowSnoozeId).join(', ')}`);

test('the periods are calendar days, not hours from now', () => {
  const tabs = [
    tab('in two weeks', at(24, 9)),
    tab('eighth day', at(18, 0)),
    tab('seventh day', at(17, 23, 59)),
    tab('day after tomorrow', at(12, 0)),
    tab('tomorrow night', at(11, 23, 59)),
    tab('tomorrow morning', at(11, 9)),
    tab('midnight', at(11, 0)),
    tab('tonight', at(10, 23, 59)),
    tab('overdue', at(10, 9))
  ];

  expect(show(tabs, at(10, 14))).toEqual([
    'Within 1 hour: overdue',
    'Today: tonight',
    'Tomorrow: midnight, tomorrow morning, tomorrow night',
    'Next 7 days: day after tomorrow, seventh day',
    'Later: eighth day, in two weeks'
  ]);
});

test('"In 1 Hour" stays within one hour, also over midnight', () => {
  expect(show([tab('a', at(11, 0, 30))], at(10, 23, 30))).toEqual(['Within 1 hour: a']);
  expect(show([tab('a', at(10, 15, 1))], at(10, 14))).toEqual(['Today: a']);
});

test('a snoozed window is one entry, in its place between the tabs', () => {
  const now = at(10, 14);
  const window = { windowSnoozeId: 'window' };
  const tabs = [tab('late', at(10, 20)), tab('w1', at(10, 18), window), tab('early', at(10, 16)), tab('w2', at(10, 18), window)];

  expect(show(tabs, now)).toEqual(['Today: early, window, late']);
  expect(groupSnoozedByPeriod(tabs, now)[0].items[1]).toEqual({
    isWindowSnooze: true, windowSnoozeId: 'window', snoozeUntil: at(10, 18), tabs: [tabs[1], tabs[3]]
  });
});

test('nothing snoozed, no periods', () => {
  expect(groupSnoozedByPeriod([])).toEqual([]);
});

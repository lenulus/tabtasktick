/** The choices in the snooze dialog are in the order in which they wake the tabs. */

import { jest } from '@jest/globals';
import '../components/snooze-modal.js';

afterEach(() => {
  jest.useRealTimers();
  document.body.innerHTML = '';
});

/** Opens the dialog at a time and returns the choices from top to bottom */
function open(date) {
  jest.useFakeTimers({ now: new Date(date) });
  const modal = new window.SnoozeModal();
  modal.show([{ id: 1 }]);
  return { modal, ids: modal.presets.map(preset => preset.id), shown: [...document.querySelectorAll('.preset-button')] };
}

test.each([
  ['Wednesday morning', '2026-12-30T09:30', ['one_hour', 'after_lunch', 'end_of_day', 'tomorrow', 'monday', 'next_week']],
  ['Wednesday at half past four', '2026-12-30T16:30', ['end_of_day', 'one_hour', 'tomorrow', 'after_lunch', 'monday', 'next_week']],
  ['Wednesday evening', '2026-12-30T20:00', ['one_hour', 'tomorrow', 'after_lunch', 'end_of_day', 'monday', 'next_week']],
  ['Sunday, when tomorrow is Monday', '2027-01-03T10:00', ['one_hour', 'after_lunch', 'end_of_day', 'tomorrow', 'monday', 'next_week']]
])('%s', (_, date, expected) => {
  const { modal, ids, shown } = open(date);
  expect(shown.map(button => button.dataset.presetId)).toEqual(expected);
  expect(ids).toEqual(expected);
  const times = modal.presets.map(preset => preset.getTime());
  expect(times).toEqual([...times].sort((a, b) => a - b));
});

test('a dialog that is opened again in the evening says that "End of Day" means tomorrow', () => {
  const { modal } = open('2026-12-30T09:30');
  const text = () => document.querySelector('[data-preset-id="end_of_day"] .preset-sublabel').textContent;
  expect(text()).toBe('5 PM');
  modal.destroy();
  jest.setSystemTime(new Date('2026-12-30T20:00'));
  modal.show([{ id: 1 }]);
  expect(text()).toBe('Tomorrow 5 PM');
});

test('"Tomorrow" is still the one that is chosen if the user only confirms', () => {
  const { modal } = open('2026-12-30T09:30');
  expect(document.querySelector('.preset-button.selected').dataset.presetId).toBe('tomorrow');
  expect(document.activeElement.dataset.presetId).toBe('tomorrow');
  expect(new Date(modal.selectedTime)).toEqual(new Date('2026-12-31T09:00'));
});

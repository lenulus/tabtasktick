import { getChangedFields } from '../services/utils/changedFields.js';

test('returns the fields that have another value', () => {
  const shown = { name: 'a', tags: ['x', 'y'], date: null, on: true, settings: { delay: 1 } };

  expect(getChangedFields(shown, structuredClone(shown))).toEqual({});
  expect(getChangedFields(shown, { name: 'b', tags: ['x'], date: '2030-01-01', on: false, settings: { delay: 2 } }))
    .toEqual({ name: 'b', tags: ['x'], date: '2030-01-01', on: false, settings: { delay: 2 } });
});

test('emptying a field and changing the order are changes', () => {
  expect(getChangedFields({ name: 'a', tags: ['x', 'y'], date: '2030-01-01' }, { name: '', tags: ['y', 'x'], date: null }))
    .toEqual({ name: '', tags: ['y', 'x'], date: null });
});

test('reports a field that was not shown', () => {
  expect(getChangedFields({}, { name: 'a' })).toEqual({ name: 'a' });
});

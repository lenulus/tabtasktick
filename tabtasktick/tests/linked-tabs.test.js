import { countLinkedTabs, getLinkedTabs } from '../services/utils/tab-snapshot.js';

const savedTabs = [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }];
const titles = task => getLinkedTabs(task, savedTabs).map(tab => tab.title);

test('a task has the pages of its snapshots', () => {
  const task = { tabIds: ['a'], tabReferences: [{ title: 'Snapshot', url: 'https://x.test/' }] };
  expect(titles(task)).toEqual(['Snapshot']);
  expect(countLinkedTabs(task)).toBe(1);
});

test('a task of an older version has tabs of its collection, in its own order', () => {
  expect(titles({ tabIds: ['b', 'deleted', 'a'], tabReferences: [] })).toEqual(['B', 'A']);
  expect(titles({ tabIds: ['b'] })).toEqual(['B']);
});

test('a task can have no pages', () => {
  expect(titles({})).toEqual([]);
  expect(countLinkedTabs({})).toBe(0);
});

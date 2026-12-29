/**
 * The order of tasks: by priority, by date, or as the user has dragged them.
 */

import 'fake-indexeddb/auto';
import { closeDB } from '../services/utils/db.js';
import { createTask, reorderTasks, updateTask } from '../services/execution/TaskService.js';
import { selectTasks, sortTasks } from '../services/selection/selectTasks.js';
import { buildCollection } from '../services/execution/CollectionService.js';
import { buildTab } from '../services/execution/TabService.js';
import { saveCompleteCollection } from '../services/utils/storage-queries.js';

beforeEach(async () => {
  closeDB();
  await new Promise(resolve => { indexedDB.deleteDatabase('TabTaskTickDB').onsuccess = resolve; });
});

afterEach(() => closeDB());

const summaries = tasks => tasks.map(task => task.summary);
const inOrder = async filters => summaries(await selectTasks({ sortBy: 'position', ...filters }));

describe('sortTasks', () => {
  test('critical is above high, not between high and low', () => {
    const tasks = ['medium', 'critical', 'low', 'high'].map(priority => ({ summary: priority, priority }));
    expect(summaries(sortTasks(tasks, 'priority', 'desc'))).toEqual(['critical', 'high', 'medium', 'low']);
    expect(summaries(sortTasks(tasks, 'priority', 'asc'))).toEqual(['low', 'medium', 'high', 'critical']);
    expect(summaries(tasks)).toEqual(['medium', 'critical', 'low', 'high']);
  });

  test.each(['asc', 'desc'])('tasks without a due date come last (%s)', order => {
    const tasks = [{ summary: 'none' }, { summary: 'late', dueDate: 2 }, { summary: 'null', dueDate: null }, { summary: 'early', dueDate: 1 }];
    expect(summaries(sortTasks(tasks, 'dueDate', order)).slice(2)).toEqual(['none', 'null']);
  });
});

describe('reorderTasks', () => {
  test('keeps the order in which the user has put the tasks', async () => {
    const [a, b, c] = [await createTask({ summary: 'A' }), await createTask({ summary: 'B' }), await createTask({ summary: 'C' })];
    await reorderTasks([c.id, a.id, b.id]);
    expect(await inOrder()).toEqual(['C', 'A', 'B']);

    await updateTask(a.id, { summary: 'A2' });
    expect(await inOrder()).toEqual(['C', 'A2', 'B']);
  });

  test('tasks that a filter hides stay where they are, and new ones come last', async () => {
    const tasks = {};
    for (const [summary, status] of [['A', 'open'], ['B', 'active'], ['C', 'open'], ['D', 'open']]) {
      tasks[summary] = await createTask({ summary, status });
    }
    await reorderTasks(['A', 'B', 'C', 'D'].map(name => tasks[name].id));
    await reorderTasks([tasks.D.id, tasks.A.id, 'deleted meanwhile', tasks.C.id]); // Only open tasks were shown
    await createTask({ summary: 'New' });

    expect(await inOrder()).toEqual(['D', 'B', 'A', 'C', 'New']);
    expect(await inOrder({ status: 'open' })).toEqual(['D', 'A', 'C', 'New']);
  });
});

test('a task that is opened again is not completed any more', async () => {
  const { id } = await createTask({ summary: 'A' });
  const { completedAt } = await updateTask(id, { status: 'fixed' });
  expect(completedAt).toBeGreaterThan(0);
  expect((await updateTask(id, { summary: 'B' })).completedAt).toBe(completedAt);
  expect(await updateTask(id, { status: 'active' })).not.toHaveProperty('completedAt');
});

test('a task can be linked to tabs that are in no folder', async () => {
  const collection = buildCollection({ name: 'Work' });
  const tab = buildTab({ collectionId: collection.id, folderId: null, url: 'https://a.test/', title: 'A', position: 0 });
  await saveCompleteCollection({ collection, folders: [], tabs: [tab] });
  const { id } = await createTask({ summary: 'A', collectionId: collection.id });
  expect((await updateTask(id, { tabIds: [tab.id] })).tabIds).toEqual([tab.id]);
});

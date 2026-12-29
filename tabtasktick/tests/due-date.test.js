/**
 * A due date is a day. It has to be the same day in every time zone and wherever it is entered.
 * The results must not depend on the time zone that the tests run in.
 */

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { jest } from '@jest/globals';
import { toDueDate, toDateInputValue, formatDueDate, isOverdue } from '../services/utils/dueDate.js';
import * as TaskService from '../services/execution/TaskService.js';
import { getOverdueTasks } from '../services/selection/selectTasks.js';
import { closeDB } from '../services/utils/db.js';
import { getTask, saveTask } from '../services/utils/storage-queries.js';

const MAY_17 = Date.UTC(2030, 4, 17);

/** The ways in which earlier versions stored May 17, 2030 */
const EARLIER_FORMATS = {
  'side panel': MAY_17,
  'task details on the dashboard': '2030-05-17',
  'task list on the dashboard': '2030-05-17T00:00:00.000Z'
};

describe('toDueDate', () => {
  test.each(Object.entries(EARLIER_FORMATS))('keeps the day that was entered in the %s', (_, value) => {
    expect(toDueDate(value)).toBe(MAY_17);
  });

  test('keeps the day of the end of day that the right-click dialog stored', () => {
    // It was the end of the day after which the picked day begins in UTC, in the zone of the user
    const endOfDay = new Date('2030-05-17');
    endOfDay.setHours(23, 59, 59, 999);
    expect(toDueDate(endOfDay.getTime())).toBe(MAY_17);
  });

  test.each([null, undefined, '', 'soon', NaN])('%p is no due date', value => {
    expect(toDueDate(value)).toBeNull();
    expect(toDateInputValue(value)).toBe('');
    expect(isOverdue(value)).toBe(false);
  });
});

test('a due date is shown as the day that was entered', () => {
  expect(toDateInputValue(toDueDate('2030-05-17'))).toBe('2030-05-17');
  expect(formatDueDate(toDueDate('2030-05-17'), { day: 'numeric' })).toBe('17');
});

test('a task is overdue when its day is over where the user is', () => {
  expect(isOverdue(MAY_17, new Date(2030, 4, 16, 12))).toBe(false);
  expect(isOverdue(MAY_17, new Date(2030, 4, 17, 0, 0))).toBe(false);
  expect(isOverdue(MAY_17, new Date(2030, 4, 17, 23, 59, 59))).toBe(false);
  expect(isOverdue(MAY_17, new Date(2030, 4, 18, 0, 0))).toBe(true);
});

describe('stored tasks', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    globalThis.indexedDB = new IDBFactory();
  });

  afterEach(() => {
    closeDB();
    jest.restoreAllMocks();
  });

  test('new and changed tasks store the day, and an empty date removes it', async () => {
    const { id } = await TaskService.createTask({ summary: 'Task', dueDate: '2030-05-17' });
    expect((await getTask(id)).dueDate).toBe(MAY_17);

    await TaskService.updateTask(id, { summary: 'Renamed' });
    expect((await getTask(id)).dueDate).toBe(MAY_17);

    await TaskService.updateTask(id, { dueDate: '2030-05-18' });
    expect(toDateInputValue((await getTask(id)).dueDate)).toBe('2030-05-18');

    await TaskService.updateTask(id, { dueDate: null });
    expect((await getTask(id)).dueDate).toBeNull();
  });

  test('due dates of earlier versions are brought into one form, and nothing else is changed', async () => {
    const base = { summary: 'Task', status: 'fixed', priority: 'low', collectionId: null, tags: ['a'], tabIds: ['t'], comments: [], createdAt: 5, completedAt: 7 };
    const values = [...Object.values(EARLIER_FORMATS), 'soon', null, undefined];
    for (const [i, dueDate] of values.entries()) {
      await saveTask({ ...base, id: `task-${i}`, ...(dueDate !== undefined && { dueDate }) });
    }

    expect(await TaskService.normalizeDueDates()).toBe(3); // Two texts, and one that is no date
    expect(await TaskService.normalizeDueDates()).toBe(0);

    const stored = await Promise.all(values.map((_, i) => getTask(`task-${i}`)));
    expect(stored.map(task => task.dueDate)).toEqual([MAY_17, MAY_17, MAY_17, null, null, undefined]);
    stored.forEach((task, i) => expect(task).toMatchObject({ ...base, id: `task-${i}` }));
  });

  test('a task that is due today is not among the overdue tasks', async () => {
    const now = new Date();
    const day = offset => Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    await TaskService.createTask({ summary: 'Yesterday', dueDate: day(-1) });
    await TaskService.createTask({ summary: 'Today', dueDate: day(0) });
    await TaskService.createTask({ summary: 'Tomorrow', dueDate: day(1) });

    expect((await getOverdueTasks()).map(task => task.summary)).toEqual(['Yesterday']);
  });
});

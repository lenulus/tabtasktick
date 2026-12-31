/**
 * Which tabs of a backup are missing, and in which window they belong
 * (services/selection/selectMissingTabs.js).
 */

import { selectMissingTabs } from '../services/selection/selectMissingTabs.js';

const url = path => (path.includes(':') ? path : `https://${path.includes('.') ? path : `${path}.test/`}`);

/** A window with one tab per path. "^" stands for a pinned tab. The IDs of its tabs start at its own */
const win = (id, paths, more = {}) => ({
  id,
  tabs: paths.map((path, index) => ({ id: id * 100 + index, url: url(path.replace('^', '')), pinned: path.startsWith('^') })),
  ...more
});
const select = (savedWindows, openWindows, snoozedTabs = []) => selectMissingTabs({
  savedWindows, openWindows, snoozedTabs: snoozedTabs.map(path => ({ url: url(path) }))
});
/** The ID of the open window for each one of the backup */
const matches = (...args) => select(...args).map(({ openWindowId }) => openWindowId);
/** Addresses of the missing tabs of each window */
const missing = (...args) => select(...args).map(({ tabs }) => (
  tabs.filter(({ openTabId, isSnoozed }) => openTabId === null && !isSnoozed).map(({ tab }) => tab.url.replace(/^https:\/\/|\.test\/$/g, ''))
));

describe('a window is recognized', () => {
  test('by its ID, if one of its tabs is still in it, whatever this shows now', () => {
    const [saved, open] = [win(1, ['a', 'b', 'c']), win(1, ['x', 'y', 'z'])];
    expect(matches([saved], [open])).toEqual([1]);
  });

  test('not by its ID alone: Chrome gives new IDs when it is started', () => {
    const open = [{ ...win(8, ['x', 'y', 'z']), id: 1 }, win(9, ['a', 'b', 'c'])];
    expect(matches([win(1, ['a', 'b', 'c'])], open)).toEqual([9]);
  });

  test('by the name that the user has given to it', () => {
    const saved = [win(1, ['a', 'b', 'c'], { name: 'Work' })];
    expect(matches(saved, [win(8, ['a', 'b', 'c']), win(9, ['x'], { name: 'Work' })])).toEqual([9]);
    // Two windows with this name: it does not tell which one it is
    expect(matches(saved, [win(7, ['x'], { name: 'Work' }), win(8, ['a', 'b', 'c']), win(9, ['x'], { name: 'Work' })])).toEqual([8]);
    // Windows without a name have none in common
    expect(matches([win(1, ['a'], { name: null })], [win(9, ['x'], { name: null })])).toEqual([null]);
  });

  test('by its pages, although most of them are gone and others were opened', () => {
    const saved = [win(1, ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8']), win(2, ['b1', 'b2', 'b3', 'b4', 'b5', 'b6'])];
    const open = [win(8, ['b2', 'b3', 'n1', 'n2', 'n3']), win(9, ['n4', 'a5', 'n5', 'a7', 'n6'])];
    expect(matches(saved, open)).toEqual([9, 8]);
  });

  test('by a single page, if there was not much more', () => {
    expect(matches([win(1, ['a', 'b'])], [win(9, ['b'])])).toEqual([9]);
    expect(matches([win(1, ['a', 'b', 'c', 'd'])], [win(9, ['d', 'x', 'y', 'z'])])).toEqual([null]);
  });

  test('by more than what every window has', () => {
    // Each window has the mail and the calendar. The first one was closed, and another one was opened
    const apps = ['^mail', '^calendar'];
    const saved = [win(1, [...apps, 'a1', 'a2', 'a3', 'a4']), win(2, [...apps, 'b1', 'b2', 'b3', 'b4'])];
    const open = [win(8, [...apps, 'x1', 'x2', 'x3', 'x4', 'x5', 'x6']), win(9, [...apps, 'b1'])];
    expect(matches(saved, open)).toEqual([null, 9]);
  });

  test('once: two windows of the backup never go into the same one', () => {
    const saved = [win(1, ['a', 'b']), win(2, ['a', 'b', 'c'])];
    expect(matches(saved, [win(9, ['a', 'b', 'c'])])).toEqual([null, 9]);
  });

  test('only if it can hold more tabs', () => {
    expect(matches([win(1, ['a', 'b'])], [win(1, ['a'], { type: 'popup' })])).toEqual([null]);
    expect(missing([win(1, ['a', 'b'])], [win(1, ['a'], { type: 'popup' })])).toEqual([['b']]);
  });

  test('never by empty tabs and pages of the browser', () => {
    const pages = ['chrome://newtab/', 'chrome://settings/', 'about:blank'];
    expect(select([win(1, [...pages, 'a', 'b', 'c'])], [win(9, pages)])).toMatchObject([{ openWindowId: null, tabs: [{}, {}, {}] }]);
  });
});

describe('a tab is missing', () => {
  test('if its page is not open any more', () => {
    expect(missing([win(1, ['a', 'b', 'c']), win(2, ['d', 'e'])], [win(1, ['a', 'c'])])).toEqual([['b'], ['d', 'e']]);
  });

  test('not if it was moved to another window', () => {
    const [first, second] = select([win(1, ['a', 'b', 'c']), win(2, ['d', 'e'])], [win(8, ['a', 'c']), win(9, ['d', 'e', 'b'])]);
    expect(first).toMatchObject({ openWindowId: 8, tabs: [{ openTabId: 800 }, { openTabId: 902 }, { openTabId: 801 }] });
    expect(second.openWindowId).toBe(9);
  });

  test('if there are fewer copies of it than before', () => {
    expect(missing([win(1, ['mail', 'a', 'b']), win(2, ['mail', 'c', 'd'])], [win(9, ['mail', 'c', 'd'])])).toEqual([['mail', 'a', 'b'], []]);
  });

  test('although its address is written in another way', () => {
    expect(missing([win(1, ['a.test/post?utm_source=mail', 'a.test/item?id=1'])], [win(9, ['a.test/post#intro', 'a.test/item?id=2'])]))
      .toEqual([['a.test/item?id=1']]);
  });

  test('not if it shows another page of its website now', () => {
    const saved = [win(1, ['shop.test/lamps', 'news.test/today'])];
    expect(missing(saved, [win(1, ['shop.test/cart', 'video.test/watch'])])).toEqual([['news.test/today']]);
    // After a restart of Chrome, nothing says that this is the same tab
    expect(missing(saved, [win(9, ['shop.test/cart', 'news.test/today'])])).toEqual([['shop.test/lamps']]);
  });

  test('if its page is gone, although another tab of the website shows one that is open as well', () => {
    const open = { id: 1, tabs: [{ id: 100, url: 'https://docs.test/two', pinned: false }] }; // Was 'one' before
    expect(missing([win(1, ['docs.test/one', 'docs.test/two'])], [open])).toEqual([['docs.test/one']]);
  });

  test('not if it is a pinned web app, whose address changes all the time', () => {
    const saved = [win(1, ['^mail.test/#/inbox', 'a', 'b'])];
    expect(missing(saved, [win(9, ['^mail.test/#/inbox/42', 'a', 'b'])])).toEqual([[]]);
    expect(missing(saved, [win(9, ['mail.test/#/inbox/42', 'a', 'b'])])).toEqual([['mail.test/#/inbox']]);
  });

  test('not if it is snoozed', () => {
    const [{ tabs }] = select([win(1, ['a', 'b', 'c', 'c'])], [win(1, ['a'])], ['c']);
    expect(tabs.map(({ openTabId, isSnoozed }) => [openTabId, isSnoozed])).toEqual([[100, false], [null, false], [null, true], [null, false]]);
  });
});

test('compares thousands of tabs quickly', () => {
  const windows = Array.from({ length: 40 }, (_, n) => win(n + 1, Array.from({ length: 50 }, (__, i) => `w${n}-${i}`)));
  const open = windows.map(({ id, tabs }) => ({ id: id + 100, tabs: tabs.filter((_, i) => i % 2).map(tab => ({ ...tab, id: tab.id + 9999999 })) }));
  const start = performance.now();
  expect(missing(windows, open).flat()).toHaveLength(1000);
  expect(performance.now() - start).toBeLessThan(2000);
});

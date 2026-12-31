/**
 * What the list of closed tabs looks like: what was closed for the same reason is together.
 */

/**
 * Sorts closed tabs into groups. Tabs that were closed in one go stay together, so that all of them
 * can be opened again. What a rule closes in the course of a day is one group, and so are the tabs
 * that the user closes one by one: otherwise the list would have a group for every single tab.
 *
 * Copies of a page that were closed in one go are one row.
 *
 * @param {Object[]} closedTabs - From ClosedTabsService.getClosedTabs: the latest first
 * @returns {Object[]} The latest first, as
 *   `{ key, type, ruleId, ruleName, closedAt, isOneTime, isWindow, rows: [{ ids, tab }] }`.
 *   `isOneTime` says whether all were closed at `closedAt`; if not, that is when the last was closed
 *
 * @example
 * groupClosedTabs(closedTabs).map(({ ruleName, rows }) => `${ruleName}: ${rows.length} pages`);
 */
export function groupClosedTabs(closedTabs) {
  const counts = new Map(); // How many tabs were closed in one go
  for (const { closedAt } of closedTabs) counts.set(closedAt, (counts.get(closedAt) ?? 0) + 1);

  const groups = new Map();
  for (const tab of closedTabs) {
    const { closedAt, closedBy: { type, ruleId, ruleName } } = tab;
    const isJoined = type === 'rule' || counts.get(closedAt) === 1;
    const key = [type, ruleId ?? ruleName, isJoined ? new Date(closedAt).toDateString() : closedAt].join('|');

    if (!groups.has(key)) {
      groups.set(key, { key, type, ruleId, ruleName, closedAt, isOneTime: true, isWindow: true, tabs: [] });
    }
    const group = groups.get(key);
    group.isOneTime &&= closedAt === group.closedAt;
    group.isWindow &&= tab.isWholeWindow;
    group.tabs.push(tab);
  }
  return [...groups.values()].map(({ tabs, ...group }) => ({ ...group, rows: listClosedPages(tabs) }));
}

/**
 * Lists closed tabs by page: copies that were closed in one go are one row.
 *
 * @param {Object[]} closedTabs - From ClosedTabsService.getClosedTabs
 * @returns {{ids: string[], tab: Object}[]} In the same order. `tab` is the first of the copies
 */
export function listClosedPages(closedTabs) {
  const rows = new Map();
  for (const tab of closedTabs) {
    const key = `${tab.closedAt}|${tab.url}`;
    if (!rows.has(key)) rows.set(key, { ids: [], tab });
    rows.get(key).ids.push(tab.id);
  }
  return [...rows.values()];
}

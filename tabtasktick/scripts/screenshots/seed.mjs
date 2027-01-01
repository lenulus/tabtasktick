/**
 * Seeding helpers for store screenshots.
 *
 * IndexedDB (collections/folders/tabs/tasks) is written from a real extension
 * page via dynamic import() of the services — safe on a normal page, NEVER in
 * the service worker. Rules go through the background message handler so the
 * SW in-memory state stays in sync.
 *
 * All page.evaluate callbacks are self-contained (they cannot close over
 * Node-side imports), so content is passed as a plain serializable argument.
 */

/**
 * Clears all IndexedDB data and seeds the collection/folder/tabs/tasks for one
 * locale's content set. Must be called on an extension page (test-page.html).
 *
 * @param {import('@playwright/test').Page} seedPage
 * @param {object} content  one locale's entry from fixtures.CONTENT
 */
export async function seedIndexedDB(seedPage, content) {
  return seedPage.evaluate(async (data) => {
    const { clearAllData } = await import('./services/utils/db.js');
    await clearAllData();

    const CollectionService = await import('./services/execution/CollectionService.js');
    const FolderService = await import('./services/execution/FolderService.js');
    const TabService = await import('./services/execution/TabService.js');
    const TaskService = await import('./services/execution/TaskService.js');

    // Collection
    const collection = await CollectionService.createCollection({
      name: data.collection.name,
      description: data.collection.description,
      icon: data.collection.icon,
      color: data.collection.color,
      tags: data.collection.tags || [],
    });

    // Folder
    const folder = await FolderService.createFolder({
      collectionId: collection.id,
      name: data.folder.name,
      color: data.folder.color,
      position: 0,
      collapsed: false,
    });

    // Tabs (with notes). collectionId is REQUIRED.
    const tabIds = [];
    for (let i = 0; i < data.tabs.length; i++) {
      const t = data.tabs[i];
      const tab = await TabService.createTab({
        collectionId: collection.id,
        folderId: folder.id,
        url: t.url,
        title: t.title,
        position: i,
        note: t.note,
      });
      tabIds.push(tab.id);
    }

    // Tasks across all four Kanban statuses.
    const taskIds = [];
    for (const tk of data.tasks) {
      const task = await TaskService.createTask({
        summary: tk.summary,
        status: tk.status,
        priority: tk.priority,
        notes: tk.notes,
        collectionId: collection.id,
      });
      taskIds.push(task.id);
    }

    return {
      collectionId: collection.id,
      folderId: folder.id,
      tabCount: tabIds.length,
      taskCount: taskIds.length,
    };
  }, content);
}

/**
 * Leaves only the given tabs and the page that is used for seeding open, in three windows, and makes
 * them look unused for as long as they say.
 *
 * @param {object} options
 * @param {import('@playwright/test').Page} options.page  an extension page
 * @param {import('@playwright/test').Worker} options.serviceWorker
 * @param {string} options.extId
 * @param {{window: number, url: string, unusedFor: number}[]} options.tabs
 * @returns {Promise<number>} how many tabs are open
 */
export async function openTabs({ page, serviceWorker, extId, tabs }) {
  const ages = await page.evaluate(async ({ tabs, extId }) => {
    const here = await chrome.tabs.getCurrent();
    const others = (await chrome.tabs.query({})).filter(tab => tab.id !== here.id);
    await chrome.tabs.remove(others.map(tab => tab.id));

    const ages = {};
    const windowIds = [here.windowId];
    for (const { window, url, unusedFor } of tabs) {
      if (windowIds[window] === undefined) {
        // Its active tab is in use, so it is one that no rule is about
        windowIds[window] = (await chrome.windows.create({ focused: false, url: `chrome-extension://${extId}/test-page.html` })).id;
      }
      const tab = await chrome.tabs.create({ windowId: windowIds[window], url, active: false });
      ages[tab.id] = unusedFor;
    }
    return ages;
  }, { tabs, extId });

  // Chrome says that all of them were just opened
  await serviceWorker.evaluate((ages) => {
    const query = chrome.tabs.query.bind(chrome.tabs);
    const now = Date.now();
    chrome.tabs.query = async options => (await query(options)).map(tab => (
      tab.id in ages ? { ...tab, lastAccessed: now - ages[tab.id] } : tab
    ));
  }, ages);

  await page.waitForFunction(async () => (await chrome.tabs.query({})).every(tab => tab.status === 'complete'));
  // "Opened today" counts only those that were used in the last 24 hours, and the chart has the others on the days before
  await page.evaluate(async (ages) => {
    const DAY = 24 * 60 * 60 * 1000;
    const tabHistory = Object.values(ages).map(age => ({ action: 'opened', timestamp: Date.now() - Math.floor(age / DAY) * DAY }));
    await chrome.storage.local.set({ tabHistory: tabHistory.sort((a, b) => a.timestamp - b.timestamp) });
  }, ages);
  return page.evaluate(async () => (await chrome.tabs.query({})).length);
}

/**
 * Adds rules from their templates, switched off: they must not change the tabs yet.
 *
 * @param {import('@playwright/test').Page} page  an extension page
 * @param {string[]} templateIds
 */
export async function addTemplateRules(page, templateIds) {
  await page.evaluate(async (ids) => {
    const { getRuleTemplates } = await import('./services/utils/ruleTemplates.js');
    const { sendMessage } = await import('./services/utils/messages.js');
    for (const [index, id] of ids.entries()) {
      const { id: originalSampleId, ...rule } = getRuleTemplates().find(template => template.id === id);
      await sendMessage({ action: 'addRule', rule: { ...rule, id, originalSampleId, priority: index + 1 } });
    }
  }, templateIds);
}

/**
 * Turns the rules on and lets them tidy up, and then adds what they did during the last days.
 *
 * @param {import('@playwright/test').Page} page  an extension page
 * @param {object} content  one locale's entry from fixtures.CONTENT
 */
export async function runRules(page, content) {
  await page.evaluate(async ({ results, closedTabs, snoozed }) => {
    const { sendMessage } = await import('./services/utils/messages.js');
    const { saveClosedTabs } = await import('./services/utils/storage-queries.js');

    const toSnooze = (await chrome.tabs.query({})).filter(tab => snoozed.includes(tab.url));
    await sendMessage({ action: 'snoozeTabs', tabIds: toSnooze.map(tab => tab.id), duration: 18 * 60 * 60 * 1000, reason: 'manual' });

    const rules = await sendMessage({ action: 'getRules' });
    await sendMessage({ action: 'patchRules', updates: rules.map(({ id }) => ({ id, enabled: true })) });
    await sendMessage({ action: 'executeAllRules' });
    // The pages that are opened for the pictures must not be too many tabs again
    const unused = (await chrome.tabs.query({ active: false, url: 'https://en.wikipedia.org/*' })).slice(-6);
    await chrome.tabs.remove(unused.map(tab => tab.id));
    await new Promise(resolve => setTimeout(resolve, 4000)); // Rules also run after changes to tabs
    await sendMessage({ action: 'clearClosedTabs' });

    const getName = ruleId => rules.find(({ id }) => id === ruleId).name;
    const getDay = (daysAgo) => {
      const date = new Date();
      date.setDate(date.getDate() - daysAgo);
      return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-');
    };
    const ruleResults = {};
    for (const { daysAgo, ruleId, counts } of results) {
      (ruleResults[getDay(daysAgo)] ??= {})[ruleId] = { name: getName(ruleId), counts };
    }
    await chrome.storage.local.set({ ruleResults });

    const now = Date.now();
    const minute = 60 * 1000;
    await saveClosedTabs(closedTabs.map(({ url, title, ruleId, minutesAgo, unusedMinutes }, index) => {
      const closedAt = now - minutesAgo * minute;
      return {
        id: `${closedAt}-${index}`, url, title, pinned: false, lastUsed: closedAt - unusedMinutes * minute,
        windowId: 1, index, isWholeWindow: false, group: null, closedAt,
        closedBy: { type: 'rule', ruleId, ruleName: getName(ruleId) }
      };
    }));
  }, content.history);
}

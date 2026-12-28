// A small in-memory browser for tests that need windows, tabs, groups, alarms and storage to
// behave together. Unlike chrome-mock.js it keeps state and enforces the Chrome rules that
// restore and snooze code has to respect, so a test can assert on what the user would see.

const later = () => new Promise(resolve => setTimeout(resolve, 0));
const clone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

export function createFakeBrowser() {
  let nextId = 100;
  const windows = new Map(); // id -> { id, state, focused, type }
  const tabs = new Map();    // id -> tab, in strip order
  const groups = new Map();  // id -> { id, windowId, title, color, collapsed }
  const alarms = new Map();  // name -> alarm
  const downloads = new Map(); // id -> { id, filename, url, state, error }
  let storage = {};
  const unopenableUrls = new Set(); // Chrome refuses these with an error
  let downloadError = null; // When set, downloads start and are then interrupted with it

  const getOr = (map, id, what) => {
    if (!map.has(id)) throw new Error(`No ${what} with id: ${id}.`);
    return map.get(id);
  };
  const tabsIn = windowId => [...tabs.values()]
    .filter(tab => tab.windowId === windowId)
    .map((tab, index) => Object.assign(tab, { index }));

  function addTab(windowId, { url = 'chrome://newtab/', pinned = false, active = false } = {}) {
    if (unopenableUrls.has(url)) throw new Error(`Cannot open ${url}`);
    const tab = { id: nextId++, windowId, url, title: url, pinned, active, groupId: -1 };
    tabs.set(tab.id, tab);
    return tab;
  }

  function removeTab(tabId) {
    const { windowId, groupId } = getOr(tabs, tabId, 'tab');
    tabs.delete(tabId);
    if (![...tabs.values()].some(tab => tab.groupId === groupId)) groups.delete(groupId);
    if (tabsIn(windowId).length === 0) windows.delete(windowId); // Last tab closes the window
  }

  const chrome = {
    windows: {
      async create({ url, state = 'normal', focused = true } = {}) {
        await later();
        const needsFocus = state === 'maximized' || state === 'fullscreen';
        if ((needsFocus && !focused) || (state === 'minimized' && focused)) {
          throw new Error('Invalid value for state');
        }
        const urls = [url ?? 'chrome://newtab/'].flat();
        const refused = urls.find(u => unopenableUrls.has(u));
        if (refused) throw new Error(`Cannot open ${refused}`);

        const win = { id: nextId++, state, type: 'normal' };
        windows.set(win.id, win);
        if (focused) windows.forEach(other => { other.focused = other === win; });
        urls.forEach((u, i) => addTab(win.id, { url: u, active: i === 0 }));
        return { ...win, tabs: clone(tabsIn(win.id)) };
      },
      async update(id, changes) {
        await later();
        return clone(Object.assign(getOr(windows, id, 'window'), changes));
      },
      async get(id) {
        await later();
        return clone(getOr(windows, id, 'window'));
      },
      async getAll() {
        await later();
        return clone([...windows.values()]);
      },
      async getLastFocused() {
        await later();
        if (windows.size === 0) throw new Error('No last-focused window');
        return clone([...windows.values()].find(win => win.focused) ?? [...windows.values()][0]);
      },
      async remove(id) {
        await later();
        getOr(windows, id, 'window');
        tabsIn(id).forEach(tab => removeTab(tab.id));
      }
    },

    tabs: {
      async create({ windowId, ...rest }) {
        await later();
        getOr(windows, windowId, 'window');
        return clone(addTab(windowId, rest));
      },
      async get(id) {
        await later();
        return clone(getOr(tabs, id, 'tab'));
      },
      async query({ windowId } = {}) {
        await later();
        return clone(windowId === undefined ? [...windows.keys()].flatMap(tabsIn) : tabsIn(windowId));
      },
      async update(id, changes) {
        await later();
        return clone(Object.assign(getOr(tabs, id, 'tab'), changes));
      },
      async remove(ids) {
        await later();
        [ids].flat().forEach(removeTab);
      },
      async group({ tabIds, groupId, createProperties }) {
        await later();
        const members = [tabIds].flat().map(id => getOr(tabs, id, 'tab'));
        let id = groupId;
        if (id === undefined) {
          id = nextId++;
          groups.set(id, { id, windowId: createProperties.windowId, title: '', color: 'grey', collapsed: false });
        }
        const group = getOr(groups, id, 'group');
        members.forEach(tab => { tab.groupId = id; tab.windowId = group.windowId; });
        return id;
      }
    },

    tabGroups: {
      async get(id) {
        await later();
        return clone(getOr(groups, id, 'group'));
      },
      async query() {
        await later();
        return clone([...groups.values()]);
      },
      async update(id, changes) {
        await later();
        return clone(Object.assign(getOr(groups, id, 'group'), changes));
      }
    },

    storage: {
      local: {
        async get(keys) {
          await later();
          const wanted = keys == null ? Object.keys(storage) : [keys].flat();
          return clone(Object.fromEntries(wanted.filter(k => k in storage).map(k => [k, storage[k]])));
        },
        async set(items) {
          const saved = clone(items); // Chrome serializes when set() is called
          await later();
          Object.assign(storage, saved);
        }
      }
    },

    alarms: {
      async create(name, info) {
        const scheduledTime = info.when ?? Date.now() + info.delayInMinutes * 60000;
        alarms.set(name, { name, scheduledTime, periodInMinutes: info.periodInMinutes });
      },
      async clear(name) {
        return alarms.delete(name);
      },
      async get(name) {
        return clone(alarms.get(name));
      }
    },

    downloads: {
      // Like Chrome, resolves when the download starts: whether it worked shows up later
      async download({ url, filename }) {
        await later();
        const download = { id: nextId++, filename, url, state: 'in_progress' };
        downloads.set(download.id, download);
        const error = downloadError;
        setTimeout(() => Object.assign(download, error ? { state: 'interrupted', error } : { state: 'complete' }), 5);
        return download.id;
      },
      async search({ id }) {
        await later();
        return clone(downloads.has(id) ? [downloads.get(id)] : []);
      },
      async removeFile(id) {
        await later();
        getOr(downloads, id, 'download').removed = true;
      },
      async erase({ id }) {
        await later();
        downloads.delete(id);
      }
    },

    runtime: { getManifest: () => ({ version: '1.0.0' }) }
  };

  return {
    chrome,
    alarms,
    unopenableUrls,

    get storage() { return storage; },
    set storage(value) { storage = clone(value); },

    set downloadError(value) { downloadError = value; },

    /** Contents of the backup files on disk, oldest first. */
    savedFiles() {
      return [...downloads.values()]
        .filter(download => download.state === 'complete')
        .map(download => JSON.parse(decodeURIComponent(download.url.slice(download.url.indexOf(',') + 1))));
    },

    /** Opens a window holding the given URLs, optionally with the first `grouped` tabs in a group. */
    openWindow(urls, { state = 'normal', focused = false, group = null, grouped = 0 } = {}) {
      const win = { id: nextId++, state, type: 'normal', focused };
      windows.set(win.id, win);
      if (focused) windows.forEach(other => { other.focused = other === win; });
      const opened = urls.map(url => addTab(win.id, { url }));
      if (group) {
        const id = nextId++;
        groups.set(id, { id, windowId: win.id, title: '', color: 'grey', collapsed: false, ...group });
        opened.slice(0, grouped).forEach(tab => { tab.groupId = id; });
      }
      return { id: win.id, tabIds: opened.map(tab => tab.id) };
    },

    /** What the user sees: each window with its URLs, state and groups. */
    view() {
      return [...windows.values()].map(win => ({
        id: win.id,
        state: win.state,
        urls: tabsIn(win.id).map(tab => tab.url),
        groups: [...groups.values()].filter(group => group.windowId === win.id).map(group => ({
          title: group.title,
          color: group.color,
          size: [...tabs.values()].filter(tab => tab.groupId === group.id).length
        }))
      }));
    },

    allUrls() {
      return [...tabs.values()].map(tab => tab.url);
    },

    closeAllWindows() {
      windows.clear();
      tabs.clear();
      groups.clear();
    }
  };
}

/** URLs like https://a.test/1 … https://a.test/n */
export function urls(host, count) {
  return Array.from({ length: count }, (_, i) => `https://${host}.test/${i + 1}`);
}

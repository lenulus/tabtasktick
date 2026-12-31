// A small in-memory browser for tests that need windows, tabs, groups, alarms and storage to
// behave together. Unlike chrome-mock.js it keeps state and enforces the Chrome rules that
// restore and snooze code has to respect, so a test can assert on what the user would see.
// Changes are reported through the same events as in Chrome.

const createEvent = () => {
  const listeners = new Set();
  return {
    addListener: listener => listeners.add(listener),
    removeListener: listener => listeners.delete(listener),
    emit: (...args) => listeners.forEach(listener => listener(...clone(args))),
    clear: () => listeners.clear()
  };
};
const createEvents = names => Object.fromEntries(names.map(name => [name, createEvent()]));

const later = () => new Promise(resolve => setTimeout(resolve, 0));
const clone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

export function createFakeBrowser() {
  let nextId = 100;
  const windows = new Map(); // id -> { id, state, focused, type }
  const tabs = new Map();    // id -> tab, in strip order
  const groups = new Map();  // id -> { id, windowId, title, color, collapsed }
  const alarms = new Map();  // name -> alarm
  const downloads = new Map(); // id -> download, as Chrome lists them
  const disk = new Map();      // path -> content of the file
  const on = {
    tabs: createEvents(['onCreated', 'onUpdated', 'onRemoved', 'onMoved', 'onAttached', 'onDetached', 'onReplaced', 'onActivated']),
    tabGroups: createEvents(['onCreated', 'onUpdated', 'onRemoved', 'onMoved']),
    windows: createEvents(['onCreated', 'onRemoved']),
    downloads: createEvents(['onChanged'])
  };
  let storage = {};
  let sessionStorage = {};
  const unopenableUrls = new Set(); // Chrome refuses these with an error
  let canOpenFiles = false; // "Allow access to file URLs" is off after an installation
  let nextDownloadId = 1;
  let downloadError = null; // When set, downloads start and are then interrupted with it
  let asksWhereToSave = false; // Chrome's setting "Ask where to save each file before downloading"

  const getOr = (map, id, what) => {
    if (!map.has(id)) throw new Error(`No ${what} with id: ${id}.`);
    return map.get(id);
  };
  const tabsIn = windowId => [...tabs.values()]
    .filter(tab => tab.windowId === windowId)
    .map((tab, index) => Object.assign(tab, { index }));

  /** Chrome notes when a tab becomes the active one of its window, and nothing when it is left */
  function activate(tab, lastAccessed = Date.now()) {
    tabsIn(tab.windowId).forEach(other => { other.active = other === tab; });
    tab.lastAccessed = lastAccessed;
    on.tabs.onActivated.emit({ tabId: tab.id, windowId: tab.windowId });
  }

  function addTab(windowId, { url = 'chrome://newtab/', pinned = false, active = false, lastAccessed, index, byExtension = false } = {}) {
    if (unopenableUrls.has(url)) throw new Error(`Cannot open ${url}`);
    if (byExtension && url.startsWith('file:') && !canOpenFiles) {
      throw new Error('Cannot navigate to a file URL without local file access.');
    }
    const { incognito = false } = windows.get(windowId);
    const tab = { id: nextId++, windowId, url, title: url, pinned, active, lastAccessed, incognito, groupId: -1, status: 'complete' };
    const strip = tabsIn(windowId);
    const position = Math.min(index ?? strip.length, strip.length); // Chrome corrects an index that is too large
    const neighbors = [strip[position - 1], strip[position]];
    if (neighbors[0]?.groupId === neighbors[1]?.groupId) tab.groupId = neighbors[0]?.groupId ?? -1; // Opened inside of a group
    const others = [...tabs.values()].filter(other => other.windowId !== windowId);
    tabs.clear();
    [...others, ...strip.slice(0, position), tab, ...strip.slice(position)].forEach(t => tabs.set(t.id, t));
    tabsIn(windowId);
    on.tabs.onCreated.emit(tab);
    if (active) activate(tab, lastAccessed);
    return tab;
  }

  function removeTab(tabId, isWindowClosing = false) {
    const { windowId, groupId } = getOr(tabs, tabId, 'tab');
    tabs.delete(tabId);
    on.tabs.onRemoved.emit(tabId, { windowId, isWindowClosing });
    leaveGroup(groupId);
    closeIfEmpty(windowId);
  }

  function startDownload(suggestedName, content, byExtensionId) {
    const download = { id: nextDownloadId++, filename: '', state: 'in_progress', byExtensionId, suggestedName, content };
    downloads.set(download.id, download);
    return download;
  }

  /** Saves the file of a download, under another name if there is one with this name already */
  function endDownload(id, { name, error } = {}) {
    const download = downloads.get(id);
    if (error) {
      Object.assign(download, { state: 'interrupted', error });
    } else {
      const [, stem, extension] = (name || download.suggestedName).match(/^(.*?)(\.[^.]*)?$/);
      let filename = `/downloads/${stem}${extension || ''}`;
      for (let n = 1; !name && disk.has(filename); n++) filename = `/downloads/${stem} (${n})${extension || ''}`;
      disk.set(filename, download.content);
      Object.assign(download, { state: 'complete', filename });
    }
    on.downloads.onChanged.emit({ id, state: { previous: 'in_progress', current: download.state } });
  }

  /** A group is gone when its last tab has left it */
  function leaveGroup(groupId) {
    if (!groups.has(groupId) || [...tabs.values()].some(tab => tab.groupId === groupId)) return;
    const group = groups.get(groupId);
    groups.delete(groupId);
    on.tabGroups.onRemoved.emit(group);
  }

  function closeIfEmpty(windowId) {
    if (tabsIn(windowId).length > 0) return;
    windows.delete(windowId); // Last tab closes the window
    on.windows.onRemoved.emit(windowId);
  }

  function updateTab(tab, changes) {
    Object.assign(tab, changes);
    on.tabs.onUpdated.emit(tab.id, changes, tab);
  }

  const chrome = {
    extension: {
      isAllowedFileSchemeAccess: async () => canOpenFiles
    },

    windows: {
      async create({ url, tabId, state = 'normal', focused = true } = {}) {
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
        on.windows.onCreated.emit(win);
        if (tabId === undefined) urls.forEach((u, i) => addTab(win.id, { url: u, active: i === 0, byExtension: true }));
        else await chrome.tabs.move(tabId, { windowId: win.id, index: -1 });
        return { ...win, tabs: clone(tabsIn(win.id)) };
      },
      async update(id, changes) {
        await later();
        const win = Object.assign(getOr(windows, id, 'window'), changes);
        if (changes.focused) windows.forEach(other => { other.focused = other === win; });
        return clone(win);
      },
      async get(id) {
        await later();
        return clone(getOr(windows, id, 'window'));
      },
      async getAll({ populate } = {}) {
        await later();
        return clone([...windows.values()].map(win => (populate ? { ...win, tabs: tabsIn(win.id) } : win)));
      },
      async getLastFocused() {
        await later();
        if (windows.size === 0) throw new Error('No last-focused window');
        return clone([...windows.values()].find(win => win.focused) ?? [...windows.values()][0]);
      },
      async remove(id) {
        await later();
        getOr(windows, id, 'window');
        // One after another, as in Chrome
        for (const tab of tabsIn(id)) {
          removeTab(tab.id, true);
          await later();
        }
      },
      ...on.windows
    },

    tabs: {
      async create({ windowId, ...rest }) {
        await later();
        getOr(windows, windowId, 'window');
        return clone(addTab(windowId, { ...rest, byExtension: true }));
      },
      async get(id) {
        await later();
        return clone(getOr(tabs, id, 'tab'));
      },
      async query(filter = {}) {
        await later();
        const properties = Object.entries(filter)
          .filter(([key]) => ['windowId', 'groupId', 'active', 'pinned', 'audible', 'discarded'].includes(key));
        return clone([...windows.keys()].flatMap(tabsIn).filter(tab => properties.every(([key, value]) => (tab[key] ?? false) === value)));
      },
      async update(id, changes) {
        await later();
        const tab = getOr(tabs, id, 'tab');
        updateTab(tab, changes);
        if (changes.active) activate(tab, changes.lastAccessed);
        return clone(tab);
      },
      async remove(ids) {
        await later();
        [ids].flat().forEach(id => removeTab(id));
      },
      async move(id, { windowId, index }) {
        await later();
        const tab = getOr(tabs, id, 'tab');
        const from = { windowId: tab.windowId, groupId: tab.groupId };
        const target = getOr(windows, windowId ?? from.windowId, 'window').id;
        const others = [...tabs.values()].filter(other => other !== tab);
        const strip = others.filter(other => other.windowId === target);
        strip.splice(index === -1 ? strip.length : index, 0, tab);
        tabs.clear();
        [...others.filter(other => other.windowId !== target), ...strip].forEach(t => tabs.set(t.id, t));
        tab.windowId = target;
        if (target === from.windowId) {
          const wasAlone = tabsIn(target).filter(other => other.groupId === from.groupId).length === 1;
          const neighborGroups = [-1, 1].map(step => tabsIn(target)[tab.index + step]?.groupId ?? -1);
          // Like Chrome: between two tabs of a group it joins that one. It stays in its own only beside it
          if (neighborGroups[0] === neighborGroups[1]) tab.groupId = wasAlone && from.groupId !== -1 ? from.groupId : neighborGroups[0];
          else if (!wasAlone && !neighborGroups.includes(from.groupId)) tab.groupId = -1;
          on.tabs.onMoved.emit(id, { windowId: target, toIndex: tab.index });
        } else {
          tabsIn(target);
          tab.groupId = -1;
          on.tabs.onDetached.emit(id, { oldWindowId: from.windowId });
          on.tabs.onAttached.emit(id, { newWindowId: target, newPosition: tab.index });
          leaveGroup(from.groupId);
          closeIfEmpty(from.windowId);
        }
        return clone(tab);
      },
      async group({ tabIds, groupId, createProperties }) {
        await later();
        const members = [tabIds].flat().map(id => getOr(tabs, id, 'tab'));
        let id = groupId;
        if (id === undefined) {
          id = nextId++;
          groups.set(id, { id, windowId: createProperties.windowId, title: '', color: 'grey', collapsed: false });
          on.tabGroups.onCreated.emit(groups.get(id));
        }
        const group = getOr(groups, id, 'group');
        // Like Chrome, puts them next to each other: to the group, from both sides, or where the first of them is
        const oldGroupIds = new Set(members.map(tab => tab.groupId));
        const strip = tabsIn(group.windowId);
        const inGroup = strip.filter(tab => tab.groupId === id);
        const isLeft = tab => tab.windowId === group.windowId && tab.index < (inGroup[0]?.index ?? 0);
        const joining = members.filter(tab => !inGroup.includes(tab));
        const block = [...joining.filter(isLeft), ...inGroup, ...joining.filter(tab => !isLeft(tab))];
        const start = inGroup[0]?.index ?? (members[0].windowId === group.windowId ? members[0].index : strip.length);
        const isOther = tab => !block.includes(tab);
        const others = [...tabs.values()].filter(tab => tab.windowId !== group.windowId && isOther(tab));
        const ordered = [...others, ...strip.slice(0, start).filter(isOther), ...block, ...strip.slice(start).filter(isOther)];
        tabs.clear();
        ordered.forEach(tab => tabs.set(tab.id, tab));
        members.forEach(tab => {
          tab.windowId = group.windowId;
          updateTab(tab, { groupId: id });
        });
        tabsIn(group.windowId);
        oldGroupIds.forEach(leaveGroup);
        return id;
      },
      async ungroup(ids) {
        await later();
        for (const tab of [ids].flat().map(id => getOr(tabs, id, 'tab'))) {
          const { groupId, windowId } = tab;
          updateTab(tab, { groupId: -1 });
          const rest = tabsIn(windowId).filter(other => groupId !== -1 && other.groupId === groupId);
          if (rest.length > 0 && rest[0].index < tab.index && tab.index < rest.at(-1).index) { // Like Chrome, puts it behind the group
            const strip = tabsIn(windowId).filter(other => other !== tab);
            strip.splice(strip.indexOf(rest.at(-1)) + 1, 0, tab);
            strip.forEach(other => tabs.delete(other.id));
            strip.forEach(other => tabs.set(other.id, other));
            tabsIn(windowId);
          }
          leaveGroup(groupId);
        }
      },
      // Like Chrome, gives the tab a new id
      async discard(id) {
        await later();
        const tab = getOr(tabs, id, 'tab');
        const strip = [...tabs.values()];
        tab.id = nextId++;
        tab.discarded = true;
        tabs.clear();
        strip.forEach(t => tabs.set(t.id, t));
        on.tabs.onReplaced.emit(tab.id, id);
        return clone(tab);
      },
      ...on.tabs
    },

    tabGroups: {
      async get(id) {
        await later();
        return clone(getOr(groups, id, 'group'));
      },
      async query({ windowId } = {}) {
        await later();
        return clone([...groups.values()].filter(group => windowId === undefined || group.windowId === windowId));
      },
      async update(id, changes) {
        await later();
        const group = Object.assign(getOr(groups, id, 'group'), changes);
        on.tabGroups.onUpdated.emit(group);
        return clone(group);
      },
      ...on.tabGroups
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
        },
        async remove(keys) {
          await later();
          for (const key of [keys].flat()) delete storage[key];
        },
        async clear() {
          await later();
          storage = {};
        }
      },
      session: {
        async get() {
          return clone(sessionStorage);
        },
        async set(items) {
          Object.assign(sessionStorage, clone(items));
        },
        async clear() {
          sessionStorage = {};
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
      async clearAll() {
        alarms.clear();
        return true;
      },
      async get(name) {
        return clone(alarms.get(name));
      }
    },

    downloads: {
      onChanged: on.downloads.onChanged,

      // Like Chrome, resolves when the download starts: whether it worked shows up later
      async download({ url, filename }) {
        await later();
        const { id } = startDownload(filename, decodeURIComponent(url.slice(url.indexOf(',') + 1)), 'this-extension');
        const error = downloadError;
        if (error || !asksWhereToSave) setTimeout(() => endDownload(id, error ? { error } : {}), 5);
        return id;
      },
      async search({ id, filename }) {
        await later();
        return clone([...downloads.values()]
          .filter(download => (id === undefined || download.id === id) && (filename === undefined || download.filename === filename))
          .map(({ content: _content, suggestedName: _name, ...download }) => ({ ...download, exists: !download.filename || disk.has(download.filename) })));
      },
      async removeFile(id) {
        await later();
        if (!disk.delete(getOr(downloads, id, 'download').filename)) throw new Error('Download file already deleted');
      },
      async erase({ id }) {
        await later();
        downloads.delete(id);
      }
    },

    runtime: { id: 'this-extension', getManifest: () => ({ version: '1.0.0' }) }
  };

  return {
    chrome,
    alarms,
    unopenableUrls,

    get storage() { return storage; },
    set storage(value) { storage = clone(value); },

    set downloadError(value) { downloadError = value; },
    set canOpenFiles(value) { canOpenFiles = value; },

    /** Forgets all event listeners, as when the service worker stops. */
    removeListeners() {
      Object.values(on).flatMap(events => Object.values(events)).forEach(event => event.clear());
    },

    /** Contents of the backup files on disk, oldest first. */
    savedFiles() {
      return [...disk].filter(([path]) => path.endsWith('.json')).map(([, content]) => JSON.parse(content));
    },

    /** Names of all files in the Downloads folder, oldest first. */
    filesOnDisk() {
      return [...disk.keys()].map(path => path.replace('/downloads/', ''));
    },

    /** The user downloads a file from a website. */
    downloadFile(name) {
      endDownload(startDownload(name, 'own work').id);
    },

    /** From now on, Chrome shows a dialog for every download. */
    askWhereToSave() { asksWhereToSave = true; },

    /** The user answers the oldest open dialog: saves the file, or cancels. */
    answerSaveDialog({ name, cancel = false } = {}) {
      const waiting = [...downloads.values()].find(download => download.state === 'in_progress');
      if (!waiting) throw new Error('No save dialog is open');
      endDownload(waiting.id, { name, error: cancel ? 'USER_CANCELED' : undefined });
    },

    /** "Clear all" on the downloads page and a restart: the files stay, and Chrome counts from 1 again. */
    clearDownloadList() {
      downloads.clear();
      nextDownloadId = 1;
    },

    /** Opens a window holding the given URLs, optionally with the first `grouped` tabs in a group. */
    /** For what happens to the active tab on its own, such as when it is moved to another window */
    setActive(id, active) { tabs.get(id).active = active; },

    openWindow(urls, { state = 'normal', focused = false, incognito = false, group = null, grouped = 0, lastAccessed } = {}) {
      const win = { id: nextId++, state, type: 'normal', focused, incognito };
      windows.set(win.id, win);
      if (focused) windows.forEach(other => { other.focused = other === win; });
      on.windows.onCreated.emit(win);
      const opened = urls.map(url => addTab(win.id, { url, lastAccessed }));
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

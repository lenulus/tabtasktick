# TabTaskTick

**Too many tabs? See what can go, and let rules keep it that way.**

TabTaskTick is a Chrome extension that finds what has piled up in your windows: duplicates, leftover meeting pages, old AI chats, articles you never got to. Clean up once, or turn on a rule that does it from now on. What it closes can be reopened for 30 days. Everything stays on your computer: no account, no cloud, no tracking.

**[Try the rules on the website](https://lenulus.github.io/tabtasktick/)**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-success.svg)](tabtasktick/manifest.json)
[![Chrome Web Store](https://img.shields.io/badge/Chrome%20Web%20Store-v1.4.17-orange.svg)](https://chromewebstore.google.com/detail/kninondobdcahcnbfknfeijdljkkbbgc)

---

## Features

### Tab health: what can go right now
The Overview page of the dashboard shows what there is to tidy up, and the rule for each of it. Look at the tabs it means, clean up **just this once**, or **turn on the rule**. You can undo both right away. Nothing changes until you click.

### Rules: tidying up that happens by itself
Start with one of 16 templates, which say what they would do with your tabs now, or build your own rule.

- **Close duplicates** in each window or everywhere
- **Keep at most 100 tabs**, or any other number, in all windows together or in each one. Only as many tabs as needed are closed, starting with those you have not used for longest
- **Close tabs that you have not used for 30 days**
- **Close leftover meeting pages** of Google Meet, Zoom, and Teams
- **Close old AI chats**, and **videos and other media** that you stopped using
- **Group** tabs by domain or category, or under a name
- **Snooze** unread articles until the weekend
- **Suspend** unused tabs, to free memory
- **Move, pin, or mute** tabs

There are 20 conditions, such as website, category, age, last use, last sound, and tab group, and they can be combined with ALL, ANY, and NONE. Rules run when tabs change, at an interval, once at a set time, or only when you say so.

A rule does what it says, and nothing else:

- No rule runs until you turn it on, and you can test it first to see which tabs it would change
- Pinned tabs and tabs in groups are protected by an option that you see in each rule. New rules start with your settings, which protect both
- The list of rules says what each one did this week

### Closed Tabs: nothing is gone for good
Every tab that TabTaskTick closes, by a rule or by hand, is kept for 30 days on the dashboard, together with the reason. Reopen one tab or all of them: each goes back to its old place, window, and tab group. The page is loaded again, so its back history and anything typed into it are gone. Tabs in private windows are not kept.

### Popup: one click from any page
Close duplicates, group by domain, snooze a tab or a whole window, suspend inactive tabs, or save the window. Below that, you see what your rules closed today, with a button to reopen it.

### Snooze
Send tabs or whole windows away. They come back at the time you choose, such as tomorrow morning or on Monday.

### Dashboard
All tabs of all windows in one place: search, sort, and filter them, and close, group, snooze, or move many at once. There are also charts of your tabs and websites, and a log of the last 50 things that you and your rules did.

### Backup & Recovery
Export your full session — or a single window — to JSON, CSV, or Markdown, or leave the tabs out and take only your rules and settings along to another computer. Schedule automatic backups with a retention policy, and restore from any backup file: everything, or only the tabs that are missing, each in the window and tab group where it was.

### Collections, Notes & Tasks
Save a window as a collection, with its tabs, groups, and notes, and open it again later. Link tasks to the tabs you need for them, and work through them on a board in the dashboard or in the side panel next to your tabs.

### Light & Dark, in seven languages
Every screen comes in light and dark. TabTaskTick follows your computer, or you choose one in the settings. It speaks English, German, Spanish, French, Japanese, Korean, and Brazilian Portuguese.

---

## Installation

### From the Chrome Web Store
Install the latest published version:
**[TabTaskTick on the Chrome Web Store](https://chromewebstore.google.com/detail/kninondobdcahcnbfknfeijdljkkbbgc)**

### From source (development)
The extension is unbundled vanilla JavaScript — no build step required.

```bash
git clone https://github.com/lenulus/tabtasktick.git
```

1. Open Chrome and go to `chrome://extensions/`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked**
4. Select the `tabtasktick/` directory (the inner folder containing `manifest.json`)

TabTaskTick needs Chrome 123 or newer.

---

## Keyboard Shortcuts

| Shortcut | Action |
|----------|--------|
| `Ctrl/Cmd + Shift + S` | Quick-snooze the current tab |
| `Alt + Shift + G` | Group all tabs by domain |
| `Alt + Shift + D` | Close duplicate tabs |

Shortcuts can be customized at `chrome://extensions/shortcuts`. If another extension uses one of these keys already, Chrome leaves the shortcut without a key; the settings page shows the current ones.

---

## Privacy

TabTaskTick is built privacy-first:

- **No cloud sync.** All data (Collections, Tasks, Rules, history) stays on your machine in IndexedDB and `chrome.storage.local`.
- **No tracking.** No analytics inside the extension, no data sent to external servers.
- **Offline ready.** Works without an internet connection.

Tabs that TabTaskTick has closed are listed for 30 days, so that you can reopen them. You can clear the list at any time, private windows are never on it, and backups do not include it.

The extension has no access to the content of the pages you visit. It reads the titles and addresses of your tabs for the features above, and never transmits them. Page icons come from Chrome's own icon store, so showing a list of saved or snoozed tabs contacts no website.

What is stored, for how long, and what each permission is for: [Privacy](https://lenulus.github.io/tabtasktick/privacy.html).

---

## Architecture

TabTaskTick follows a strict **services-first** design with a clean separation between *selection* (what to act on) and *execution* (how to act). All business logic lives in shared services; the UI surfaces (popup, dashboard, side panel) are thin presentation layers that call into them.

```
User Interfaces  →  Selection Services  →  Execution Services  →  Chrome APIs
(popup, dashboard,    (selectTabs,           (groupTabs, SnoozeService,
 side panel, rules)    detectSnoozeOps)        WindowService, ...)
```

- **Manifest V3** with a module service worker (`background-integrated.js`)
- **Vanilla JS** — no frameworks, no bundler
- **Chart.js** for dashboard analytics
- **IndexedDB** for primary local storage

Deeper documentation lives in [`docs/`](docs/):
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — system design and decisions
- [`docs/service-dependencies.md`](docs/service-dependencies.md) — service dependency map
- [`docs/service-usage-examples.md`](docs/service-usage-examples.md) — real-world workflows
- [`CLAUDE.md`](CLAUDE.md) — full service catalog and engineering conventions

---

## Project Structure

```
tabtasktick/
├── manifest.json              # Manifest V3 definition
├── background-integrated.js   # Service worker / coordinator (thin)
├── popup/                     # Toolbar popup UI
├── sidepanel/                 # Tasks + collections side panel
├── dashboard/                 # Full-page dashboard, Kanban board & analytics
├── options/                   # Settings page
├── services/                  # ALL shared business logic
│   ├── selection/             #   what to act on (read-only filtering)
│   ├── execution/             #   how to act (state modification)
│   └── utils/                 #   pure helpers (db, formatters, ...)
├── components/                # Colors for light and dark, snooze dialog
├── lib/                       # Rules engine, DSL, scheduler, modals
├── icons/
└── tests/                     # Unit (Jest) + E2E (Playwright)
```

---

## Development

Commands run from inside the `tabtasktick/` directory:

```bash
cd tabtasktick
npm install            # install dev dependencies

npm run lint           # ESLint (incl. custom local rules)
npm test               # unit tests (Jest)
npm run test:coverage  # unit tests with coverage
npx playwright install chromium   # once, for the end-to-end tests
npm run test:e2e       # end-to-end tests (Playwright)
```

To package a release zip for the Chrome Web Store, use the helper script from the repo root:

```bash
./package-ext.sh --patch   # build + bump patch version
./package-ext.sh --help    # see all options
```

> **Note:** Chrome extension service workers do **not** support dynamic `import()`. All imports must be static and at the top of the file. See [`CLAUDE.md`](CLAUDE.md) for this and other critical conventions before contributing.

---

## Contributing

Contributions are welcome. Before opening a PR:

1. Read [`CLAUDE.md`](CLAUDE.md) for the architecture principles (services-first, separation of concerns, no duplicate logic).
2. Keep surfaces thin — shared logic belongs in `services/`.
3. Run `npm run lint` and `npm test` and make sure both pass.
4. Keep changes small and focused, with clear commit messages.

Bug reports and feature ideas are welcome via [GitHub Issues](https://github.com/lenulus/tabtasktick/issues).

---

## License

Released under the [MIT License](LICENSE) — Copyright © 2025 Anthony Laforge.

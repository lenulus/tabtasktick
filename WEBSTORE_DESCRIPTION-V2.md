# Chrome Web Store: text and pictures for 1.5.0

The store shows plain text, without headings, bold text or tables. The blocks below can be pasted as they are.

The translations have the same text: [de](./WEBSTORE_DESCRIPTION-V2-de.md), [es](./WEBSTORE_DESCRIPTION-V2-es.md), [fr](./WEBSTORE_DESCRIPTION-V2-fr.md), [ja](./WEBSTORE_DESCRIPTION-V2-ja.md), [ko](./WEBSTORE_DESCRIPTION-V2-ko.md), [pt_BR](./WEBSTORE_DESCRIPTION-V2-pt_BR.md). The headlines of the pictures are in `tabtasktick/scripts/screenshots/fixtures.mjs`.

## Title

Comes from `appName` in `_locales/*/messages.json`.

```text
TabTaskTick: Tab & Task Manager
```

## Short description

Comes from `appDesc` in `_locales/*/messages.json`. Chrome allows 132 characters.

```text
Tab manager with rules: close duplicates and forgotten tabs, group and snooze the rest, reopen what you miss. Local, no account.
```

## Long description

```text
Too many tabs? TabTaskTick shows you what can go, and its rules keep it that way.

Open it and see what has piled up: the same page three times, leftover meeting pages, AI chats from last week, articles you never got to. For each of them you can look at the tabs it means. Then clean up just this once, or turn on the rule and let it happen by itself. Changed your mind? Undo brings the tabs back.

Everything stays on your computer. No account, no tracking, free and open source.


RULES THAT TIDY UP FOR YOU

• Close duplicates, in each window or everywhere. The same page can stay open in two windows if you want it there.
• Keep at most 100 tabs, or any other number. When there are more, only as many as needed are closed, starting with those you have not used for longest.
• Close the pages that Google Meet, Zoom and Teams leave behind after a call.
• Close AI chats that you have not opened for a week. The chats themselves stay in your account.
• Close videos and other media a day after you stopped using them.
• Group tabs by website.
• Snooze unread articles until the weekend.
• Suspend tabs that you have not used for a day, to free memory.

Start with one of 15 ready-made rules, or build your own from 20 conditions: website, category, age, last use, last sound, tab group and more. Test a rule before you turn it on, and see which tabs it would change.


YOU STAY IN CONTROL

• No rule runs until you turn it on.
• New rules leave your pinned tabs and tab groups alone. You can change that for each rule.
• Every tab that a rule closes is listed for 30 days, with the reason. Reopen it with one click, in its old window and tab group.
• Each rule tells you what it did this week.


ONE CLICK IN THE POPUP

Close duplicates, group tabs by website, snooze a tab or a whole window, suspend what you have not used for an hour, or save the window for later.


NOT NOW? SNOOZE IT

Send a tab or a whole window away, and it comes back tomorrow morning, on Monday, or whenever you say.


BACKUPS

Back up every hour, day or week, to your Downloads folder. Restore everything, only the tabs that are missing, or only your rules and settings, for example on another computer.


ALSO INCLUDED

• Collections: save a window with its tabs, groups and notes, and open it again later.
• Tasks: a to-do list and a board, linked to the tabs you need for them.
• A dashboard to search, sort, move and close tabs in all windows at once.
• Light and dark mode, and seven languages.


PRIVATE BY DESIGN

• Your data is stored in your browser and is never sent anywhere.
• TabTaskTick sees the titles and addresses of your tabs, not what is on the pages.
• Tabs that you open in Incognito are never put on the list of closed tabs.


KEYBOARD SHORTCUTS

Ctrl+Shift+S (Mac: Cmd+Shift+S): snooze the current tab
Alt+Shift+G: group tabs by website
Alt+Shift+D: close duplicates
You can change them at chrome://extensions/shortcuts


OPEN SOURCE

Read the code, report a problem or suggest something: https://github.com/lenulus/tabtasktick
```

## Pictures

`npm run screenshots` in `tabtasktick/` makes them in `tabtasktick/screenshots/<locale>/`, 1280 x 800 pixels, in all languages. The store shows five at most. See [the README of the script](./tabtasktick/scripts/screenshots/README.md).

| File | Headline |
|---|---|
| `01-tab-health.png` | See what can go, then let a rule handle it |
| `02-rules.png` | Rules tidy up for you, and say what they did |
| `03-tab-limit.png` | Too many tabs? Close the ones you forgot |
| `04-closed-tabs.png` | Closed by mistake? Reopen it within 30 days |
| `05-popup.png` | The whole cleanup, one click away |

There are three more to choose from: `06-tasks.png`, `07-collection.png` and `08-snooze.png`.

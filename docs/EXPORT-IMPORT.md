# TabTaskTick - Backup & Restore Guide

The page **Backup & Restore** of the dashboard saves everything to a file and restores it from there. For backups that are made automatically, see **Scheduled Backups** on the same page.

About scheduled backups:

- They are saved in the Downloads folder. The last five are kept, and older ones are deleted. Backups that you have removed from Chrome's download list stay in the folder: an extension can only delete files that are in the list.
- If Chrome is set to **Ask where to save each file before downloading**, it also asks for these backups. A backup counts once you have saved it, and no older one is deleted before that.

## Backing Up

1. Open the dashboard and choose **Backup & Restore**.
2. Choose the scope (all windows, or only the current one), what to include, and the format.
3. Click **Backup Now** and choose where to save the file `tabmaster-export-YYYY-MM-DD.json`.

| Format | For | Can be restored |
|--------|-----|-----------------|
| Full Backup (`.json`) | Backups, moving to another computer | Yes |
| Spreadsheet (`.csv`) | Analyzing the open tabs | No |
| Document (`.md`) | Reading | No |

### What a Full Backup Holds

- **Session**: open tabs, tab groups (names, colors, collapsed or not) and windows
- **Rules**
- **Snoozed tabs** with the time at which they wake up
- **Settings** and **statistics**
- **Collections** with their folders, tabs, settings and dates
- **Tasks**, in collections and outside, with their comments, due dates, linked tabs, dates of creation and completion, and the order that you have dragged them into

If any part cannot be read, the backup fails with an error instead of leaving that part out.

### What Is Not in a Backup

- Passwords, form data, cookies and browsing history
- Tabs of incognito windows
- Data of other extensions

Addresses and titles are stored as plain text. Think about what they say before you share a backup.

## Restoring

1. Drop the `.json` file on **Restore from Backup**, or click there to choose it.
2. Check the preview.
3. Choose where the tabs should open:
   - **New Window(s)**: one new window for each window in the backup. Your open windows stay as they are
   - **Current Window**: all tabs are added to this window
   - **Replace All Windows**: restores the backup first and then closes the tabs that were open before. If any tab could not be opened, nothing is closed. Saved collections that were open are closed with all their tabs
4. Choose the options and click **Restore Backup**.

How the parts are combined with what you have:

| Part | What happens |
|------|--------------|
| Rules | A rule that you have already is replaced, others are added, also if they have the name of another rule. No rule runs because it was imported. From a backup of version 1.4.16 or older, rules that would now act on more tabs than before are imported switched off |
| Snoozed tabs | Are added. Tabs whose time has passed wake up |
| Settings | Replace yours. This option is off unless you tick it |
| Collections and tasks | Are added. Importing the same backup twice gives you two copies |
| Statistics | Are not restored |

Pages of the browser itself (such as `chrome://settings`) cannot be opened by an extension and are left out.

Backups of older versions can be restored, too. They do not hold comments, linked tabs or tasks without a collection.

## The File

```json
{
  "format": "TabMaster Export v2.0",
  "created": "2030-05-17T10:30:00.000Z",
  "scope": "all-windows",
  "session": {
    "windows": [],
    "tabs": [],
    "groups": []
  },
  "extensionData": {
    "rules": [],
    "snoozedTabs": [],
    "settings": {},
    "statistics": {},
    "collections": [],
    "tasks": []
  }
}
```

`extensionData.tasks` holds the tasks without a collection. The others are stored with their collection, in `tasks`. They name linked tabs by their place in the collection, because IDs are new after an import.

It is ordinary JSON, so other programs can read it. For example, to count tabs by website:

```python
import json
from collections import Counter
from urllib.parse import urlparse

with open('tabmaster-export-2030-05-17.json') as f:
    data = json.load(f)

for domain, count in Counter(urlparse(tab['url']).netloc for tab in data['session']['tabs']).most_common(10):
    print(f'{domain}: {count} tabs')
```

## Troubleshooting

- **No file is saved**: check whether Chrome asks where to save files, and whether the dashboard shows an error
- **"Invalid TabMaster export file"**: only full backups (`.json`) can be restored
- **Some tabs are missing after restoring**: the result says how many could not be opened. The file still has their addresses

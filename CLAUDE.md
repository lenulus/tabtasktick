# TabTaskTick - Architecture & Implementation Guide

## ⚠️ CRITICAL: NO SHORTCUTS

**YOU MUST NOT take shortcuts when encountering problems.**

- **DO NOT comment out failing tests** - Fix the underlying issue
- **DO NOT skip debugging** - Investigate root causes, don't work around them
- **DO NOT remove features** - If something doesn't work, make it work
- **DO NOT silently reduce scope** - Ask the user before cutting anything
- **DO NOT avoid difficult problems** - Face them head-on

**When you encounter:**
- Failing tests → Debug and fix them
- Crashes or errors → Investigate the root cause
- Missing functionality → Implement it fully
- Unexpected behavior → Understand why and correct it

**Before removing or deferring anything, you MUST:**
1. Attempt to fix it yourself
2. Clearly explain the problem to the user
3. Get explicit approval to defer/remove

## Core Architecture Principles

### Non-Negotiable Goals

1. **One Behavior**: Same functionality across all surfaces (dashboard/popup, background/worker, rules runner)
2. **Services-First**: All logic lives in shared services; surfaces are thin presentation layers
3. **No Magic**: Every side effect is an explicit call; every option is a parameter
4. **Deterministic**: Same inputs → same outputs; handle collisions predictably
5. **Maintainable**: Small PRs, strong tests, clear docs, remove dead code immediately
6. **Separation of Concerns**: Selection (what to act on) is separate from Execution (how to act)

### Implementation Rules

- **If two places have similar logic, it MUST move to `/services/*` and both call it**
- **NO duplicate implementations** - everything has one source of truth
- **Surfaces (popup, dashboard, etc) are THIN** - they only handle UI, not business logic
- **Services handle ALL business logic** - surfaces just call services
- **Every option is explicit** - no hidden defaults or magic behavior
- **Dead code is deleted immediately** - not commented out or left around
- **NEVER skip or defer TODO items without explicit user approval** - If you think something should be skipped, ASK FIRST. Do not silently mark features as "deferred to Phase X" or "not yet implemented". The user decides what gets deferred, not you.

### Separation of Concerns Pattern

- **UI Layer**: Handles user-based selection
  - User clicks, checkbox selections, list selections
  - Returns selected entity IDs
  - Stays THIN - no business logic

- **Selection Services**: Handle bulk selection by filtering (business logic)
  - Filtering patterns (all ungrouped, by domain, by age, duplicates, etc.)
  - Return arrays of entity IDs
  - Example: `selectUngroupedTabs(windowId)`

- **Execution Services**: Handle operations on provided entities
  - Take entity IDs and perform operations
  - No selection logic, only execution
  - Example: `groupTabs(tabIds, options)`

- **Usage**:
  - **Bulk operations**: UI → Selection Service (filtering) → Execution Service
  - **User selections**: UI (user picks items) → Execution Service
  - **Rules engine**: Does matching (custom filtering) → Execution Service

### Directory Structure

```
/services/               # ALL shared business logic
  ├── selection/         # Selection services (what to act on)
  │   ├── selectTabs.js            # Tab selection patterns
  │   ├── selectDuplicates.js      # Which copies of a page to close
  │   ├── ruleConditions.js        # What rule conditions mean
  │   ├── ruleProtection.js        # What rules leave alone: pinned tabs and tabs in groups
  │   ├── tabLimit.js              # Rules that run only with too many tabs, and how many they act on
  │   ├── healthReport.js          # What there is to tidy up now, and the rule for it
  │   ├── selectMissingTabs.js     # Which tabs of a backup are not open, and in which window they belong
  │   ├── detectSnoozeOperations.js # Window/tab snooze detection
  │   └── ...
  ├── execution/         # Execution services (how to act)
  │   ├── groupTabs.js              # Tab grouping execution
  │   ├── SnoozeService.js          # Tab/window snoozing
  │   ├── WindowService.js          # Window-level orchestration
  │   ├── TabActionsService.js      # Basic tab operations
  │   ├── SuspensionService.js      # Tab suspension (discard)
  │   ├── TabTimeService.js         # Remembers when each tab was opened and left, and how long it has played
  │   ├── ClosedTabsService.js      # Remembers what the extension has closed, and reopens it
  │   ├── UndoService.js            # Takes back what was just done to many tabs
  │   ├── RuleResultsService.js     # What each rule did in the last seven days
  │   ├── TabHistoryService.js      # When tabs were opened and closed, for the overview
  │   ├── DeduplicationOrchestrator.js # Duplicate removal
  │   ├── executeSnoozeOperations.js # Snooze orchestration
  │   ├── ScheduledExportService.js # Auto-backup system
  │   ├── ExportImportService.js    # Data export/import
  │   ├── ProgressiveSyncService.js # Keeps open collections up to date with their windows
  │   ├── CaptureWindowService.js   # Saves a window as a collection
  │   ├── RestoreCollectionService.js # Opens a saved collection
  │   ├── ClearDataService.js       # Deletes everything that is stored
  │   └── ...
  └── utils/             # Utility services
      ├── snoozeFormatters.js # UI text formatting
      ├── snoozedPeriods.js # Snoozed tabs by day, as lists show them
      ├── closedTabGroups.js # Closed tabs by reason or by page, as lists show them
      ├── collectionWindow.js # What a window looks like as a collection
      ├── html.js         # Makes values safe to insert into HTML
      ├── favicon.js      # Icons of web pages, from Chrome's icon store
      ├── lastUse.js      # When a tab was last in use
      ├── dueDate.js      # Due dates of tasks: days, not moments
      ├── changedFields.js # What the user has changed in a form
      ├── serialQueue.js  # Runs async tasks one at a time
      ├── closingTabs.js  # Closes tabs, and knows which ones wait for "Leave site?"
      ├── conditionFormatter.js # Rule conditions in words
      ├── tabLimitFormatter.js # Tab limits of rules in words
      ├── ruleProtectionFormatter.js # What a rule leaves alone, in words
      ├── ruleTemplates.js # Rules that the user can add as they are
      ├── meetingPages.js # Pages of Google Meet, Zoom and Teams
      ├── undo.js         # The button "Undo"
      ├── reopenTabs.js   # The buttons "Reopen" and "Reopen All" of closed tabs
      ├── sameValue.js    # Whether two stored values are the same
      ├── WindowNameService.js # Names of windows
      ├── console-capture.js # Log level and debug recorder
      └── listeners.js    # Safe async listener wrapper

/popup/                  # THIN presentation layer
/dashboard/              # THIN presentation layer
/background.js           # THIN coordinator - calls services
/components/theme.css    # ALL colors, for light and dark
/lib/theme.js           # Applies the choice of light or dark, on every page
/lib/engine.v2.services.js # Rules engine - does selection, calls execution services
/lib/scheduler.js       # Decides when rules run (immediate, repeat, once)
```

## Service Directory

Comprehensive catalog of all services in TabTaskTick. See `/docs/service-dependencies.md` for dependency diagram and `/docs/service-usage-examples.md` for real-world workflows.

### Selection Services (Read-Only Filtering)

#### selectTabs.js

**Purpose**: Generalized tab selection with 15+ filter criteria

**Key Features**:
- Flexible filter composition (domain, age, grouping, audio state, etc.)
- URL normalization for duplicate detection. Everything in an address counts, unless it is known not to matter (tracking parameters, `#section`). When in doubt, two tabs are different pages: closing a page that was needed is worse than leaving a copy open. For well-known pages `KNOWN_PAGES` has a list: of the parameters that matter if the path or an ID says what a page shows, and of those that do not matter for every kind of search
- `minAge` and `maxAge` mean the time since the last use (`getLastUse`)
- Tab statistics calculation (single-pass optimization)
- Rule engine integration (legacy and modern rule formats). `selectTabsMatchingRule` leaves out pinned tabs if the rule protects them (see ruleProtection.js)
- Tabs that are still loading are never duplicates, and private tabs are no duplicates of normal ones (`getDuplicateKey`)
- `selectLastCopies` picks the tabs that a rule with "Is Duplicate" and "Close" leaves open, so that it does not close every copy of a page

**When to Use**: Any time you need to select tabs based on criteria, whether for bulk operations, rule matching, or UI filtering

**Example**:
```javascript
import { selectTabs } from './services/selection/selectTabs.js';

// Select old, ungrouped tabs from specific domains
const tabs = await selectTabs({
  domain: ['reddit.com', 'twitter.com'],
  minAge: 7 * 24 * 60 * 60 * 1000, // Not used for 7 days
  grouped: false,
  currentWindow: true
});
```

**Dependencies**: chrome.tabs, chrome.tabGroups (statistics and group names in rules), chrome.windows, ruleConditions, ruleProtection, selectDuplicates, lastUse, TabTimeService (reads the times)

**Exports**: selectTabs, selectTabsMatchingRule, selectLastCopies, getCurrentWindowId, getLastFocusedWindowId, normalizeUrlForDuplicates, getDuplicateKey, matchesFilter, getTabStatistics, findDuplicates, areDuplicates, extractDomain, extractOrigin

---

#### selectDuplicates.js

**Purpose**: Which copies of a page to close, and which one stays (`selectCopiesToClose`, `pickCopyToKeep`, `groupCopies`)

**Rules**:
- Pure functions on tabs that have a `dupeKey`. The number of duplicates in the popup, previews, buttons and rules all use them, so they always agree
- `keep: 'preferred'` is for actions of the user: a pinned copy stays, or else the one the user is looking at, or else the oldest. Rules use what their author chose
- With `protectPinned`, pinned copies are never closed, but they count as the copy that stays

---

#### ruleConditions.js

**Purpose**: The single definition of rule condition subjects and operators, shared by the rules engine and the rule editor

**Key Features**:
- A condition is answered with yes, no or unknown. Only "yes" matches, and NOT or a NONE group never turns "unknown" into a match
- "Unknown" covers blank values, invalid regexes, unknown subjects, tabs whose page has not loaded, and group names of ungrouped tabs
- The editor uses the same check (`findConditionProblem`) to refuse conditions that could never match
- `simplifyConditions` rewrites older names and forms of conditions into the current ones, without changing what matches. The editor shows the result; conditions that it has no fields for are shown as text and saved as they are

**When to Use**: To add or change a condition subject or operator. Add it here first, then its label in `services/utils/conditionFormatter.js` and its operators in `lib/conditions-builder.js`; a test checks that all of them agree

**Example**:
```javascript
import { matchesConditions, findConditionProblem } from './services/selection/ruleConditions.js';

findConditionProblem({ subject: 'url', operator: 'contains', value: '' }); // → 'value' (blank)

// To find the tabs that match a rule, use selectTabsMatchingRule: it builds the context
const isMatch = matchesConditions(tab, { all: [{ subject: 'muted', operator: 'is', value: false }] }, context);
```

**Dependencies**: None (pure functions)

**Exports**: CONDITION_SUBJECTS, matchesConditions, getRuleConditions, isGrouped, usesSubject, findConditionProblem, simplifyConditions, isGroup

---

#### ruleProtection.js

**Purpose**: What a rule leaves alone although it matches: pinned tabs (`rule.flags.skipPinned`), and, when it groups tabs, those that are in a group already (`rule.flags.keepGroups`)

**Rules**:
- **The rule alone decides.** Without a flag there is no protection, so the same rule always does the same. The rules engine never reads the settings, and nothing may be left alone that the rule does not mention: the user could not tell why
- The settings "Protect Pinned Tabs" (`skipPinnedByDefault`) and "Protect Tab Groups" (`keepGroupsByDefault`) are on by default. They are for buttons, such as "Close Duplicates" and "Group by Domain", and new rules start with them (`getDefaultFlags`). The editor shows them for a new rule, and `withDefaultFlags` adds them to rules that come without flags, such as templates
- A protection has no exceptions. A tab in a protected group stays there, also if the group is named after another domain, or if Chrome has put it there because it was opened from a link: a rule cannot tell that from what the user wants
- Changing one of these settings changes no rule. The options page asks whether to update the rules that would differ (`selectRulesToUpdate`, message `setRuleProtection`)
- A rule with a condition about pinned tabs or groups does what the condition says, and one that unpins tabs reaches pinned ones. `getReasonWithoutEffect` says so, and the editor shows the option as disabled, with the reason
- A new protection follows the same pattern: a flag, a setting that is on by default, both in `PROTECTIONS`, and a higher `RULES_VERSION` that gives stored rules the flag for what they did before

**Dependencies**: ruleConditions, action-validator (pure functions). The texts are in `ruleProtectionFormatter.js`

**Exports**: PROTECTIONS, getDefaultFlags, withDefaultFlags, getReasonWithoutEffect, isProtecting, selectRulesToUpdate

---

#### tabLimit.js

**Purpose**: Rules with a tab limit, `rule.tabLimit = { count, scope: 'all' | 'window', onlyAsNeeded }`: whether there are too many tabs (`measureTabLimit`), and which of the matching tabs the rule acts on (`selectTabsOverLimit`)

**Rules**:
- Every open tab counts, also one that the rule does not match or must leave alone. That is why the engine gets `openTabs` beside `tabs`. For a rule that suspends, only tabs that are not suspended count: it would never get back to its limit otherwise
- With `onlyAsNeeded`, a rule that closes, snoozes or suspends acts on as many tabs as are too many, those that were not used for longest first. Active and playing tabs are never among them, and pinned ones are not if the rule protects them. Actions that do not change the number of tabs (`getLimitEffect` returns null) apply to every tab that matches
- The engine asks what the rule would do without the limit (a dry run), and then lets it act only on what `selectTabsOverLimit` picks (`context.actOn`). A tab that the rule could not close or snooze does not use up a place
- A limit that is not a number is never exceeded
- Only a rule with a limit can do without conditions (`when: { all: [] }` matches every tab)
- What a rule does is read with `getActionTypes(rule)` (`lib/action-validator.js`), which knows older names of actions
- `tabLimitFormatter.js` has the texts for the list of rules and the editor. The editor asks the background what the rule would do now (`previewRule` with `rule`), so it always agrees with what happens

**Dependencies**: lastUse, action-validator

**Exports**: getLimitEffect, measureTabLimit, selectTabsOverLimit

---

#### selectTasks.js and TaskService.js

**Purpose**: Select and sort tasks; create and change them

**Rules**:
- Sort with `sortTasks(tasks, sortBy, sortOrder, { collectionNames })`. It knows that "critical" is above "high", and puts tasks without a value last
- The tabs of a task are snapshots in `tabReferences` (`tab-snapshot.js`), so they can be opened again after they were closed. Do not write the old `tabIds`: they are ignored if there are snapshots
- Offer to open the tabs of a task only if it has any (`countLinkedTabs(task)` in `tab-snapshot.js`). `getLinkedTabs(task, savedTabs)` says which ones, also for tasks of older versions
- `reorderTasks(taskIds)` stores the order into which the user has dragged the tasks that are shown. Tasks that a filter hides keep their places. Sorting by `'position'` shows this order
- `completedAt` is set when a task is completed and removed when it is opened again

---

#### CollectionService.js (`addPage`) and TabService.js (`findSavedTab`)

**Purpose**: Add a page to a collection, or to a new one, together with its note (message `addPageToCollection`); find the saved tab that holds the note of an open tab (message `getTab` with Chrome's ID)

**Rules**:
- Notes belong to the tabs of collections. "Add Note" on a tab that is in none asks for a collection, and stores nothing until the user saves
- `findSavedTab` also finds the page in a collection that is not open. A second "Add Note" shows the same note, and does not add the tab again
- Pages that Chrome does not let us open again (`isSystemTab`) are not added

---

#### healthReport.js, ruleTemplates.js and dashboard/modules/views/health-report.js

**Purpose**: "Tab health" on the overview: what there is to tidy up now, and the rule that does it. Each suggestion can be turned on, or run just this once, and taken back right away

**Rules**:
- **A suggestion says exactly what its buttons do.** A suggestion is a rule template (`ruleTemplates.js`), and what it finds is the preview of that rule by the rules engine (`getHealthReport`). Never count or select tabs for it in another way
- A rule that the user has already, switched off, is suggested itself, so that there are not two of them. Nothing is suggested if it is on, or if the user has changed what it does (`getSuggestedRule`). Do not change the IDs of templates: installed rules have them as `originalSampleId`
- To add a suggestion, add a template and an entry in `SUGGESTIONS`, and the texts `dashboard_health_<id>_one` and `_other`. With `minTabs` it is only shown for that many tabs: three pages of Chrome are worth a suggestion, one is not. README and store texts say how many templates there are
- "Undo" does not open empty tabs (`isEmptyPage`), because they are not on the list of closed tabs. The text below the suggestion says so
- Messages: `getHealthReport`, `runSuggestion { id, tabLimit, keep }` (`keep: true` turns the rule on, `false` runs it once), `hideSuggestion`, `undo { undoIds }`. "Undo" also takes back the rule: a new one is deleted, one that the user had is as before. If the user has changed it since, it is only switched off
- "Just this once" is `closedBy.type: 'report'` on the list of closed tabs, and does not count as something that a rule did
- The dashboard opens by itself once, after the installation, and never after an update. Chrome also reports `install` for an unpacked extension each time it starts: `seedInstall()` knows whether the user is new
- The overview has this order: the numbers in one low row, the suggestions (side by side on large screens), the charts, and at the end the recent activity with what the rules did this week next to it. With many suggestions the numbers still have to be visible without scrolling
- Chrome has groups in each window, so a website that is open in four windows gets four groups with the same name. Lists show such a website once, with the number of windows
- Rules are managed on the page "Rules Engine". The report links to it. The list of templates there says what each would do now (`getTemplatePreviews`), found out in the same way
- Media tabs (`close_media`) are those that have played for more than a minute, not those of certain websites. Whether a tab has played is only known since the extension was installed, so this suggestion appears later than the others

**Exports**: getHealthReport, getSuggestedRule, getTemplatePreviews; getRuleTemplates, DEFAULT_TAB_LIMIT

---

#### meetingPages.js

**Purpose**: Which pages are left over from meetings with Google Meet, Zoom and Teams (`getMeetingPage(url)`, rule condition `meeting`)

**Rules**:
- `app`: the page has only opened the app, or says that the meeting is over. `browser`: a call takes place in it, or did: its address does not change when the call ends. A page that is in neither list is no meeting page
- **Chrome does not say whether a call is going on.** A rule for `browser` pages must also ask for a tab that was silent and not used for an hour (`last_sound`, `last_access`), as the template does. A call in which everyone is muted is silent too
- The addresses are what these services used at the end of 2026. When one changes, the rule stops closing its pages. It must never close others: keep the patterns narrow

---

#### selectMissingTabs.js

**Purpose**: Which tabs of a backup are not open any more, and in which open window each of them belongs. Pure function on the windows of the backup and the open ones

**Rules**:
- A window is recognized by its ID if one of its tabs or pages is still in it, by the name that the user has given to it, or by its pages. Pages that are open in several windows, such as the mail, say little. When in doubt it is another window, and its tabs open in a new one: that is easier to correct than tabs in a wrong window
- A page that is open anywhere is not missing, also if the tab was moved. Copies are counted
- A tab that shows another page of its website now is still there. This is known by its ID, and after a restart of Chrome for pinned tabs only
- A snoozed tab is not missing
- `findRestoredWindow` (in `collectionWindow.js`) is for windows that Chrome has just restored, with nearly all of their pages. Here, most of them can be missing

**Exports**: selectMissingTabs

---

#### detectSnoozeOperations.js

**Purpose**: Smart window/tab snooze detection - determines if user selection represents complete windows or partial tabs

**Key Features**:
- Automatic window detection (all tabs selected = window operation)
- Per-window analysis with context
- Window title generation for UI display
- Tab validation (check if tabs still exist)

**When to Use**: Before snoozing - converts tab selection into appropriate window or tab operations

**Example**:
```javascript
import { detectSnoozeOperations } from './services/selection/detectSnoozeOperations.js';

const selectedTabIds = [123, 456, 789];
const { operations, summary } = await detectSnoozeOperations(selectedTabIds);

// operations = [{ type: 'window', windowId: 1, windowTitle: 'github.com (8 tabs)', tabCount: 8 }]
// summary = { windowCount: 1, individualTabCount: 0, isSingleWindow: true, isMixed: false }
```

**Dependencies**: chrome.tabs API only

**Exports**: detectSnoozeOperations, validateTabIds

---

### Execution Services (State Modification)

#### TabActionsService.js

**Purpose**: Basic tab operations - close, pin, mute, move

**Key Features**:
- Batch processing with graceful error handling
- Partial success support (some tabs may fail, others succeed)
- `closeTabs(tabIds, { closedBy })` puts the tabs on the list of closed tabs (see ClosedTabsService). Close all of them with one call: only then is it known whether a whole window is closed
- Group preservation during tab moves. Moving never changes which window has the focus
- `moveTabsToWindow` takes a window ID, `'new'` or `'current'`. With `reuseWindow: true`, `'new'` uses the window that already has only these tabs, so that a rule does not open one window after another. With `dryRun: true` it only says what would move

**When to Use**: For basic tab manipulation that forms building blocks for higher-level features

**Example**:
```javascript
import * as TabActionsService from './services/execution/TabActionsService.js';

const result = await TabActionsService.closeTabs([123, 456, 789], { closedBy: { type: 'user', time: Date.now() } });
console.log(`Closed ${result.closed.length}, errors: ${result.errors.length}`);
```

**Dependencies**: ClosedTabsService, closingTabs, chrome.tabs, chrome.tabGroups, chrome.windows

**Exports**: closeTabs, pinTabs, unpinTabs, muteTabs, unmuteTabs, moveTabsToWindow

---

#### SnoozeService.js

**Purpose**: Tab and window snoozing with automatic restoration

**Key Features**:
- Tab metadata storage (URL, title, favicon, group)
- Stored list is the source of truth; one alarm (`snooze_next_wake`) is derived from it, so alarms lost in an extension update are rebuilt on worker start
- An entry is removed only after its tab has opened; a tab that cannot be opened stays snoozed with a `wakeError` and is retried by the periodic check
- Snoozed windows always wake as windows (via WindowService.restoreWindow)
- Tabs that could not come back the way they were (`getReasonToStayOpen`) stay open, and `snoozeTabs` returns them as `leftOpen`: private tabs (their addresses must not be stored), and local files unless the user allows access to them. Every surface tells the user, with `formatLeftOpen`
- Flexible restoration modes for individual tabs (original/current/new window)
- Lazy initialization (handles service worker restarts)
- Whatever the user snoozes is noted in the history: call `logSnoozed(count)` in `background-integrated.js` for every new way to snooze. What a rule snoozes is noted with the rule

**When to Use**: For snoozing individual tabs or window-level operations (typically via WindowService)

**Example**:
```javascript
import * as SnoozeService from './services/execution/SnoozeService.js';

await SnoozeService.initialize(); // On worker start: loads the list and rebuilds alarms

const snoozeUntil = Date.now() + (60 * 60 * 1000); // 1 hour
const { snoozed, leftOpen } = await SnoozeService.snoozeTabs([123, 456], snoozeUntil, {
  reason: 'manual',
  restorationMode: 'original'
});
```

**Dependencies**: chrome.tabs, chrome.alarms, chrome.storage, chrome.extension, windowCreation, WindowService (waking windows and metadata cleanup)

**Exports**: initialize, snoozeTabs, getReasonToStayOpen, addSnoozedTabs, wakeTabs, wakeAllSnoozed, claimForWaking, finishWaking, releaseFromWaking, getSnoozedTabs, deleteSnoozedTab, rescheduleSnoozedTab, handleAlarm

---

#### WindowService.js

**Purpose**: Window-level orchestration - snooze, restore, deduplication

**Key Features**:
- Window metadata preservation (position, state, focused status)
- Delegates to SnoozeService for tab-level operations
- Reuses the windowCreation utility to restore windows (DRY principle)
- Window-scoped deduplication
- Orphaned metadata cleanup

**When to Use**: For window-level operations that require coordination across multiple services

**Example**:
```javascript
import * as WindowService from './services/execution/WindowService.js';

// Snooze entire window
await WindowService.snoozeWindow(123, 2 * 60 * 60 * 1000, {
  reason: 'user_requested',
  restorationMode: 'original'
});

// Deduplicate tabs in specific window
await WindowService.deduplicateWindow(123, 'oldest');
```

**Dependencies**: SnoozeService, ClosedTabsService, windowCreation, selectTabs, DeduplicationOrchestrator

**Exports** (snooze and window operations): snoozeWindow, restoreWindow, deleteSnoozedWindow, getWindowMetadata, getAllWindows, deduplicateWindow, cleanupOrphanedWindowMetadata

---

#### SuspensionService.js

**Purpose**: Tab memory suspension using chrome.tabs.discard

**Key Features**:
- Configurable protection filters (pinned/active/audible)
- Tab stays visible in strip, reloads on click
- Batch suspension with skip/error tracking
- `canSuspend(tab, options)` says whether a tab would be suspended, for previews and counts
- "Suspend Inactive" in the popup (`suspendInactiveTabs` in `background-integrated.js`) is for tabs of the window that were not used for an hour. The texts say so: change them together
- A suspended page loads again. Chrome keeps what was typed into its fields, except for the last seconds, but not what was typed into editors of websites, such as a mail that the website has not saved. That is why tabs that were just used are left alone

**When to Use**: To free memory by suspending unused tabs

**Example**:
```javascript
import { suspendTabs } from './services/execution/SuspensionService.js';

const result = await suspendTabs([123, 456, 789], {
  includePinned: false, // Protect pinned tabs
  includeActive: false, // Protect active tab
  includeAudible: false // Protect tabs playing audio
});

console.log(`Suspended: ${result.suspended.length}, Skipped: ${result.skipped.length}`);
```

**Dependencies**: chrome.tabs

**Exports**: suspendTabs, canSuspend

---

#### TabTimeService.js

**Purpose**: Remembers when each open tab was opened, when the user left it, and how long it has played sound. Chrome only says when the user switched to a tab (`tab.lastAccessed`): a page that was read for three hours until just now looks as if nobody had used it for three hours

**Key Features**:
- Stored under `tabTimes`, because the service worker stops whenever it has nothing to do
- A suspended tab gets a new ID and keeps its time
- After a restart of Chrome all tabs have new IDs. A restored window is recognized if more than half of its pages, and at least two, are open in one window again, and one of them was last used before the restart (compared with `tabTimesSavedAt`). Pages that Chrome is set to open at every start are new each time
- If it is not known when a tab was opened, it counts as opened when it was last used. A tab can look younger than it is, but never older: a rule may close old tabs
- The active tab of each window is in use, also while another window is in front. When it stops being the active one, it was left (`leftAt`)
- `quietSince`: when a tab that is silent now has last played sound, or was opened if it never has (rule condition `last_sound`). It says nothing about whether it has played at all
- `playedFor`: how long a tab has played in total (rule condition `time_playing`). Sounds under 10 seconds are those of notifications and do not count, and it starts over on another website. This is how media tabs are recognized
- Sound starts and stops all the time during a call, so these changes are stored after 20 seconds, not after 2. It must stay less than 30: Chrome stops the service worker then
- Pages of the extension can read the times as well. They read what is stored each time, and never write
- Tells who asks (`onWindowsRestored`) which window is which after a restart of Chrome

**When to Use**: For the age of a tab (rule condition `age`), for its last use (`last_access`, inactive tabs), and for both in exports. **Never use `tab.lastAccessed` for the last use**: get the tabs from `addTabTimes` and call `getLastUse(tab)` (`services/utils/lastUse.js`)

**Example**:
```javascript
import { addTabTimes } from './services/execution/TabTimeService.js';
import { getLastUse } from './services/utils/lastUse.js';

const [tab] = await addTabTimes(await chrome.tabs.query({}));
const age = Date.now() - tab.createdAt;
const unusedFor = Date.now() - getLastUse(tab);
```

**Dependencies**: domainUtils, chrome.tabs, chrome.storage

**Exports**: initialize, addTabTimes, getCreationTimes, setCreationTime (Test Mode), reset

---

#### ClosedTabsService.js

**Purpose**: "Closed Tabs" on the dashboard: remembers for 30 days which tabs the extension has closed, and why, and opens them again in their old window, place and group

**Rules**:
- **Every place that closes tabs says why**, with `closedBy: { type, time, ruleId?, ruleName? }`. `type` is `'rule'`, `'report'` (a suggestion of the health report, just once), `'duplicates'`, `'user'` or `'import'`; `time` is the same for everything that is closed together. In the background, `getClosedBy(type, rule)` returns it, or nothing while Test Mode runs. Without `closedBy` a tab is not remembered
- `expectClosing` notes where the tabs are, before they are closed. A tab gets on the list when Chrome says that it is gone, so it is not there if the user stays on a page that asks "Leave site?"
- Private tabs must never be stored. Empty tabs, snoozed tabs, and windows whose tabs are saved in a collection are not on the list either
- A window that is gone comes back only if all of its tabs were closed together. Otherwise its tabs go to the last window that was used, and never to a private one (`findOpenWindow` in `windowCreation.js`)
- Rules that close tabs and run on their own leave a reopened tab alone until it is closed or Chrome restarts (`withoutReopenedTabs`). Rules that the user runs do not
- Backups do not include the list
- `groupClosedTabs` (`services/utils/closedTabGroups.js`) decides what the page shows together, and `listClosedPages` which copies are one row, on the page and in the popup
- Pages open closed tabs with `reopenTabs(ids)` in `services/utils/reopenTabs.js`, which says what to tell the user, and asks first if there are many
- The popup asks for the tabs of today only (`getClosedTabs({ since })`): it loads every 5 seconds, and the list can have thousands

**Example**:
```javascript
import { getClosedTabs, reopenTabs } from './services/execution/ClosedTabsService.js';

const [latest] = await getClosedTabs();
const { reopened, failed } = await reopenTabs([latest.id]);
```

**Dependencies**: TabTimeService, lastUse, windowCreation, serialQueue, storage-queries, chrome.tabs, chrome.tabGroups, chrome.storage.session

**Exports**: initialize, expectClosing, cancelClosing, getClosedTabs, reopenTabs, clearClosedTabs, followWindows, withoutReopenedTabs

---

#### UndoService.js and undo.js

**Purpose**: The button "Undo" right after something was done to many tabs: grouped tabs go back to their old place, window and group, closed ones are opened again, snoozed ones are woken

**Rules**:
- `takeSnapshot()` before, `remember(before, { groupedTabIds, snoozedTabs, closedAt, data })` after. It returns the ID for `undo(id)`, which works once. Pages call `undo(undoIds)` in `services/utils/undo.js`, which says what to tell the user
- What the user has changed since then stays: tabs that were closed, or that are no longer in the group into which they were put, are left alone
- **It is only offered right after grouping, and not later in the history.** Chrome keeps no record of groups, and the older a snapshot is, the more of what the user did since would be mixed up. Snapshots are gone when Chrome is closed (`chrome.storage.session`)
- Moving a tab between two tabs of a group puts it into that group. `putBack` moves first, and sets the groups afterwards

**Example**:
```javascript
import { takeSnapshot, remember, undo } from './services/execution/UndoService.js';

const before = await takeSnapshot();
await groupTabs(tabIds, { byDomain: true });
const undoId = await remember(before, { groupedTabIds: tabIds });
await undo(undoId); // When the user clicks "Undo"
```

**Dependencies**: ClosedTabsService, SnoozeService, serialQueue, chrome.tabs, chrome.tabGroups, chrome.storage.session

**Exports**: initialize, takeSnapshot, remember, getUndoData, undo; undo (in `undo.js`)

---

#### RuleResultsService.js

**Purpose**: "What your rules did this week" on the overview, and the line under each rule on the Rules page. Stores numbers only, per rule, day and action (`addResults`, `getResults`, `removeResults`). The background calls `addResults` whenever a rule has run

---

#### TabHistoryService.js

**Purpose**: When tabs were opened and closed in the last 30 days, for "opened today" and the chart on the overview (`addOpenedTab`, `addClosedTab`, `addToHistory`)

**Rules**:
- Closing a window makes Chrome report all of its tabs at the same moment. Listeners that each read a stored list, add to it and write it back overwrite each other: 20 tabs counted as one. Collect what is new, and write it in a `createSerialQueue`
- The start and the end of Chrome do not count. At its start it reports every restored tab through `onCreated`, with the status `unloaded`; a tab that the user opens never has that status there. Only an installed extension gets these events, not one that Playwright loads

---

#### groupTabs.js

**Purpose**: Tab grouping by domain, by website category, or under a name

**Key Features**:
- Domain-based grouping (automatic organization), or by category (`byCategory: true`, websites without a category stay as they are)
- Custom name grouping (manual organization)
- Window boundary respect (perWindow option)
- Group reuse (adds to existing groups with matching names)
- Plan-then-execute pattern (supports dry-run preview)
- Never changes which window has the focus: `chrome.tabs.group` with `createProperties: { windowId }` does not need it
- The popup, the dashboard and the shortcut group by domain through `groupTabsByDomain` in `background-integrated.js`, which notes it in the history and leaves out tabs that are in a group while tab groups are protected in the settings (`keptInGroups` says how many). Tabs that the user has selected are grouped as asked

**When to Use**: For organizing tabs into Chrome's native tab groups

**Example**:
```javascript
import { groupTabs } from './services/execution/groupTabs.js';

// Group by domain within current window
const result = await groupTabs([123, 456, 789], {
  byDomain: true,
  perWindow: true,
  collapsed: false
});

console.log(`Created ${result.summary.groupsCreated} groups`);
```

**Dependencies**: chrome.tabs, chrome.tabGroups, chrome.windows

**Exports**: groupTabs

---

#### DeduplicationOrchestrator.js

**Purpose**: Unified duplicate tab removal with scope control

**Key Features**:
- Three scope modes: global (all windows), per-window (each isolated), window (specific only)
- Multiple keep strategies: preferred, oldest, newest, mru, lru, all (closes nothing), none (closes every copy). See `selectDuplicates.js`
- URL normalization via selectTabs (consistent duplicate detection)
- `onlyClose` limits which tabs may be closed. The others still count as copies
- If the copy in front of the user is closed, the one that stays is shown, also in another window (`showCopiesThatStay` in `closeDuplicatesCore.js`). A window comes to the front only while Chrome is in front itself: rules also run while the user works in another program
- Knows when suspended tabs were opened and last used, although they have new IDs (TabTimeService)
- The popup, the shortcut and the context menu go through `findAndCloseDuplicates` in `background-integrated.js`, which adds the setting for pinned tabs, the statistics and the activity log. It returns `{ closedCount, closedAt }`: with `closedAt` the popup finds them on the list of closed tabs

**When to Use**: Any duplicate removal operation - provides consistent behavior across all surfaces

**Example**:
```javascript
import { deduplicate } from './services/execution/DeduplicationOrchestrator.js';

// Remove duplicates globally, keep oldest
const result = await deduplicate({
  scope: 'global',
  strategy: 'oldest',
  dryRun: false
});

const closed = result.filter(r => r.success).length;
console.log(`Closed ${closed} duplicates`);
```

**Dependencies**: selectTabs (getDuplicateKey), selectDuplicates, TabTimeService, closeDuplicatesCore

**Exports**: deduplicate, deduplicateGlobal, deduplicatePerWindow, deduplicateWindow

---

#### executeSnoozeOperations.js

**Purpose**: Orchestrates snooze operation execution from detection results

**Key Features**:
- Processes operations sequentially (windows first, then tabs)
- Delegates window operations to WindowService
- Delegates tab operations to SnoozeService
- Time validation (rejects past timestamps)
- Graceful error handling with partial success

**When to Use**: After detectSnoozeOperations - coordinates actual snooze execution

**Example**:
```javascript
import { detectSnoozeOperations } from './services/selection/detectSnoozeOperations.js';
import { executeSnoozeOperations } from './services/execution/executeSnoozeOperations.js';

const { operations, summary } = await detectSnoozeOperations([123, 456]);
const snoozeUntil = Date.now() + (2 * 60 * 60 * 1000); // 2 hours

const result = await executeSnoozeOperations({
  operations,
  snoozeUntil,
  options: { reason: 'manual', restorationMode: 'original' }
});

console.log(`Snoozed ${result.summary.tabsSnoozed} tabs`);
```

**Dependencies**: WindowService, SnoozeService

**Exports**: executeSnoozeOperations, validateOperations

---

#### ScheduledExportService.js

**Purpose**: Automatic backup system with scheduled snapshots

**Key Features**:
- Configurable frequency (hourly, daily, weekly); hourly ignores the time of day
- Automatic backup to Downloads folder
- Retention policy, applied after every backup
- Storage-optimized (files on disk, metadata in storage)
- Stored `nextRun` is the source of truth; one alarm (`scheduled_backup`) is derived from it, so alarms lost in an extension update are rebuilt on worker start. Starting the worker never moves `nextRun`
- A backup missed while Chrome was closed runs about a minute after the worker starts
- A backup is recorded only once its file is saved; a failed one is stored as `lastError` (shown in the dashboard) and retried every hour
- If Chrome is set to ask where to save each file, that can take hours. Until then the backup is stored as `pendingBackup` and no other one starts; `handleDownloadChanged` records it
- Chrome reuses download numbers once its list was cleared. Never delete or show a file by its number alone: `findDownload` checks that it is the backup

**When to Use**: For automatic backup scheduling - call `initialize()` on every worker start

**Example**:
```javascript
import * as ScheduledExportService from './services/execution/ScheduledExportService.js';

await ScheduledExportService.initialize(); // On worker start: rebuilds the alarm if it is missing

// Configure daily backups at 2 AM, keep the last 5
await ScheduledExportService.enableScheduledExports({
  frequency: 'daily',
  time: '02:00',
  retention: 5
});

// Force backup now. getExportContext is an async function that returns the background's
// loaded `{ state }`, so a backup never runs on state that is not loaded yet
const backup = await ScheduledExportService.triggerManualBackup(getExportContext);
console.log(backup.success ? `Backup: ${backup.filename}` : `Failed: ${backup.error}`);
```

**Dependencies**: ExportImportService (snapshot creation), serialQueue, chrome.alarms, chrome.storage, chrome.downloads

**Exports**: initialize, enableScheduledExports, disableScheduledExports, getScheduledExportConfig, triggerManualBackup, getBackupHistory, deleteBackup, validateBackup, handleAlarm, handleDownloadChanged

---

#### ExportImportService.js

**Purpose**: Multi-format data export/import with session restoration

**Key Features**:
- Three output formats: JSON (complete), CSV (spreadsheet), Markdown (human-readable)
- Tabs are optional in both directions: `includeTabs: false` when exporting, `shouldImportTabs: false` when importing. A file without tabs has empty lists in `session`, so that older versions can read it as well. Without tabs, an import changes no window, whatever the scope is
- Four import scopes: new-windows, missing-tabs, current-window, replace-all
- missing-tabs opens only what is not open any more, in the windows where it was (`selectMissingTabs`, `openTabsInPlace` in windowCreation). `getMissingTabs(data)` says beforehand what that is; the page shows it. It moves and closes nothing, and takes the focus from no window
- Session restoration (window states, groups, pinned tabs), one source window at a time via windowCreation
- `success` is false if any tab could not be opened; `failed.tabs` has the count
- replace-all restores first, then closes the tabs that were open before, and only if every tab opened. It closes whole windows, so that collections that are open in them keep all their tabs
- An imported rule replaces the same rule, not one that only has the same name (`isSameRule`)
- Snoozed tabs of a backup that are still snoozed are not added again
- Private windows are not saved, unless the user asks for that very window
- Backups have a `rulesVersion`. The rules of older backups are updated like those of an older version (see Rule Scheduling)

**When to Use**: For manual exports, imports, or session restoration

**Example**:
```javascript
import { exportData, importData } from './services/ExportImportService.js';

// Export current session
const jsonData = await exportData({
  format: 'json',
  includeGroups: true,
  includeWindowMetadata: true
});

// Import session (new windows)
const result = await importData(jsonData, { scope: 'new-windows' }, state, changeRules);

console.log(`Restored ${result.imported.windows} windows, ${result.imported.tabs} tabs, ${result.failed.tabs} failed`);
```

**Dependencies**: selectMissingTabs, windowCreation, SnoozeService, TabActionsService, TabTimeService, lastUse, WindowService, ProgressiveSyncService, migrate-rules, chrome.tabs, chrome.windows, chrome.downloads

**Exports**: exportData, importData, getMissingTabs

---

#### ProgressiveSyncService.js, CaptureWindowService.js, RestoreCollectionService.js

**Purpose**: Saved collections - save a window, keep the collection up to date while it is open, open it again

**Key Features**:
- Tracking compares the saved collection with the window as it is now (`compareWithWindow` in `collectionWindow.js`) and saves the differences in one transaction. Chrome events only start the timer: they decide when to look, never what to write
- The timer is not restarted by further changes, so a page that keeps changing its title cannot hold up saving
- Whether tracking is on is read from the database at every sync, not from memory
- Closing a window saves nothing: the collection keeps the tabs that it had. Closing its tabs one by one removes them from the collection, so use `ProgressiveSyncService.closeWindow` to put a window away (it saves the last changes first), or `releaseWindow` first if the window has to stay
- A window has one collection at most, and a collection has one window at most. Opening an open collection focuses its window (`alreadyOpen: true`)
- A tab that is snoozed stays in its collection. A tab that is moved to another window is removed, and brings its note along if it comes back or if that window has a collection (`movedTabs`)
- After a restart of Chrome all windows have new IDs. `connectRestoredWindows` finds the window of each collection that was open by its pages (`findRestoredWindow`), before `WindowService.rebuildCollectionCache` closes the collections that have none
- When Chrome is quit, it can still tell that its windows were closed. `windowClosedAt` says so, and is stored in the same transaction that closes the collection: anything written after that can be lost
- `tab.tabId` and `folder.groupId` are only stored while the collection is open. `bindToWindow` sets them and `unbindFromWindow` clears them

**When to Use**: `captureWindow` and `restoreCollection` for saving and opening, followed by `trackCollection`. Call `refreshSettings` after changing a collection's settings, and `untrackCollection` before deleting it

**Rules for changing this code**:
- Every place that saves a window as a collection gets the default name from `suggestCollectionName`
- Change a collection together with its tabs or folders only through `changeCompleteCollection` (in `storage-queries.js`), and its own record through `changeCollection`. Reading, waiting and then saving loses what was changed in between
- Bind and unbind through `WindowService`, not `CollectionService`

**Example**:
```javascript
import * as CaptureWindowService from './services/execution/CaptureWindowService.js';
import * as ProgressiveSyncService from './services/execution/ProgressiveSyncService.js';

const { collection } = await CaptureWindowService.captureWindow({ windowId, metadata: { name: 'Research' } });
await ProgressiveSyncService.trackCollection(collection.id);
```

**Dependencies**: WindowService, SnoozeService, CollectionService, collectionWindow, windowCreation, storage-queries, chrome.tabs, chrome.tabGroups, chrome.windows, chrome.storage.session

**Exports**: captureWindow, suggestCollectionName; restoreCollection; initialize, connectRestoredWindows, trackCollection, untrackCollection, closeWindow, releaseWindow, refreshSettings, syncCollectionFromWindow, flush, getSyncStatus and diagnostics

---

#### ClearDataService.js

**Purpose**: "Clear All Data" - deletes everything that the extension has stored, and all alarms

**Key Features**:
- Services keep copies of their data in memory and would write deleted data back with their next change. This service makes each of them drop its copy. A service that notes events all the time, such as TabTimeService, has to drop it before and after its stored data is deleted: an event in between makes it read the old data again
- Backup files in the Downloads folder stay

**When to Use**: Send the `clearAllData` message; the background also resets the rules and settings that it keeps itself. **A service that starts to keep stored data in memory has to be reset here**

**Dependencies**: SnoozeService, ClosedTabsService, ProgressiveSyncService, WindowService, TabTimeService, db, chrome.storage, chrome.alarms

**Exports**: clearAllData

---

### Utility Services (Pure Functions)

#### html.js and favicon.js

**Purpose**: Show text and icons of web pages without giving those pages any influence on ours, and without telling anyone

**Rules**:
- Page titles, addresses, group names and imported data are written by others. Pass every value in an HTML string through `escapeHtml()`, or set it with `textContent`. The lint rule `local/no-unescaped-html` and `npm test` report what is missing (see `eslint-plugin-local/README.md`)
- In a `style` attribute use `safeColor(color, fallback)`: escaping does not stop `red; background: url(...)`
- Never show `tab.favIconUrl`: it asks the website for the icon each time. `getFaviconUrl(tab.url)` takes it from Chrome's icon store (permission `favicon`), which has a globe for pages that it does not know

**Example**:
```javascript
import { escapeHtml, safeColor } from './services/utils/html.js';
import { getFaviconUrl } from './services/utils/favicon.js';

card.innerHTML = `
  <img src="${escapeHtml(getFaviconUrl(tab.url))}">
  <span style="color: ${safeColor(group.color, 'grey')}">${escapeHtml(tab.title)}</span>
`;
```

**Dependencies**: None (`getFaviconUrl` uses chrome.runtime.getURL)

**Exports**: escapeHtml, safeColor; getFaviconUrl

---

#### components/theme.css and lib/theme.js

**Purpose**: Light and dark. `theme.css` has every color under a name, with a value for each (`light-dark(light, dark)`). Pages follow the computer, unless the user has chosen one in the settings (`settings.theme`)

**Rules**:
- Never write a color anywhere else, also not in a `style` attribute or in HTML that JavaScript puts together: use `var(--…)`. `npm test` finds colors in other files, names that do not exist, and texts that could not be read (`tests/theme.test.js`). Only colors that are data stay as they are, such as those of tab groups and collections
- Choose a name by what it is for, not by how it looks. The comment at the top of `theme.css` says what each kind is for. `--primary-color` is for surfaces and lines; as text it is `--primary-text`
- On a filled button or badge the text is `--on-color`, which is white in both modes. `--bg-primary` is not: it is dark in dark mode
- Every page loads both files first in its `<head>`. `theme.js` is not a module, because modules run after the page is shown: the page would be white for a moment
- What is drawn on a canvas does not know the names. Get the color with `getComputedStyle`, and draw again on the `themechange` event of the document (see the charts in `overview.js`)
- `light-dark()` needs Chrome 123 (`minimum_chrome_version` in the manifest)

---

#### dueDate.js

**Purpose**: Due dates that are the same day in every time zone, and wherever they are entered and shown

**Rules**:
- A due date is stored as the timestamp at which its day starts in UTC. `new Date(task.dueDate)` with local getters or `toLocaleDateString()` shows the day before in America. Use the functions below
- `TaskService` accepts the value of a date field ("2030-05-17") and stores it with `toDueDate`. Surfaces send the value as it is
- A task that is due today is not overdue (`isOverdue`)

**Example**:
```javascript
import { toDateInputValue, formatDueDate, isOverdue } from './services/utils/dueDate.js';

dateInput.value = toDateInputValue(task.dueDate); // → "2030-05-17", or "" without a due date
label.textContent = formatDueDate(task.dueDate);  // → "5/17/2030"
label.classList.toggle('overdue', isOverdue(task.dueDate));
```

**Dependencies**: None (pure functions)

**Exports**: toDueDate, toDateInputValue, formatDueDate, isOverdue

---

#### changedFields.js

**Purpose**: Forms save only what the user has changed in them (`getChangedFields(shown, edited)`)

**Rules**:
- A page does not know what was changed on another page since it was loaded. A form that sends all of its fields undoes that
- Load the record when the form is opened, not from the list that the page shows. Read the fields right after showing them, and again with the same function when the user saves
- A field that saves when it is left (such as the note of a tab) does nothing if its value is the same as before

**Example**:
```javascript
import { getChangedFields } from './services/utils/changedFields.js';

const { task } = await sendMessage({ action: 'getTask', id });
showForm(task);
const shown = readFields();
// When the user saves:
await sendMessage({ action: 'updateTask', id, updates: getChangedFields(shown, readFields()) });
```

**Dependencies**: None (pure function)

**Exports**: getChangedFields

---

#### messages.js, duration.js and dashboard/modules/core

**Rules for the pages of the extension**:
- Send messages to the background with `sendMessage` (`services/utils/messages.js`). It throws if the background reports an error; `chrome.runtime.sendMessage` returns `{ error }` like a success. Show the success message after it, and report a caught error to the user
- Show durations with `formatDuration(ms)` (`services/utils/duration.js`), in the language of the user
- Show dialogs of the dashboard with `openDialog(element, onDismiss)` and hide them with `closeDialog(element)` (`core/dialog.js`). They handle Escape, the focus, the Tab key and the ARIA roles, also for a dialog on top of another. Page shortcuts do not run while `isDialogOpen()`
- Change which tabs are selected through `handleTabSelection`, `setTabsSelected`, `selectAllTabs` and `clearSelection` (`core/shared-utils.js`), never through the checkboxes. Act on `getSelectedTabIds()`: it leaves out selected tabs that a search or filter hides
- `dashboard.css` and `lib/conditions-builder.css` style the same page, and both have groups with a header and actions. Start a selector with its container (`.group-card`, `.condition-group >`), and in the rule editor with `#ruleModal` where `dashboard.css` has a rule for all of its fields
- Everything has one name: duplicates are closed, tabs are suspended, rules are deleted. IDs of windows and other internal details are not shown. Entries of the history are texts in the language of the user (`activityFormatter.js`)
- Register shortcuts in `keyboard-shortcuts.js` with a translated description. The help dialog lists what is registered
- The popup has this order: the bar at the top, the numbers, Quick Actions, rules, snoozed tabs. Chrome shows 600 pixels of a popup at most, so the numbers and the buttons have to stay small enough for the rules to begin above that. The numbers are above the buttons, so they always take up the same space, also before they are loaded
- The bar at the top is for everything that asks or warns the user, one at a time (`showBar` in `popup.js`): Test Mode, or else the review prompt, or else "Try Collections". It is decided before the popup is shown and never comes later: it would move the buttons just as the user clicks one. Whatever else comes and goes is below the buttons

---

#### console-capture.js

**Purpose**: Hides console messages below the log level, and records the last 500 of the background and the test panel (`startRecording`, `getRecordedLogs`)

**Rules**:
- The recorder is how logs are extracted when a problem is hard to diagnose: "Copy All Logs" in the test panel and "Copy Debug Info" in the popup (developer mode). Keep it working; it is not dead code
- It has every message, also those that the log level hides, and where it came from. It survives the end of the service worker, and is gone when Chrome is closed
- Nothing else may replace `console.log` and the like: the last one to do so silences the others

---

#### closingTabs.js

**Purpose**: Closes tabs, and knows which ones are still being closed (`removeTabs`, `isBeingClosed`)

**Rules**:
- Use `removeTabs(ids)` in place of `chrome.tabs.remove`, or better `closeTabs` (`TabActionsService`), which also puts them on the list of closed tabs. If a page asks "Leave site?", Chrome waits for the answer, and never reports it if the user stays
- Code that looks for copies of a page leaves out tabs that are being closed (`isBeingClosed(tab)`). Otherwise it closes the other copy, and there is none left once the user leaves the page

---

#### conditionFormatter.js

**Purpose**: Rule conditions in the language of the user: `describeConditions(conditions)`, and the labels of subjects, operators, categories and origins. `getSubjectHint(subject)` has what the name of a subject does not say; the rule editor shows it below the condition

**When to Use**: Wherever a condition is shown. The list of rules and the rule editor both use it, so they call everything the same. Stored rules can have older forms: pass them through `convertOldConditions` (`lib/migrate-rules.js`) and `simplifyConditions` first

---

#### WindowNameService.js

**Purpose**: Names of windows: those that the user has given (`getWindowNames`, `updateWindowNames`), and what the others are called (`getDefaultWindowName`)

**Rules**:
- Store only names that the user has given. The others are made up from what is open each time they are shown; stored ones would be outdated, and come back after the user has removed them
- Chrome gives windows new IDs after a restart. `refreshWindowNames` finds them again by their websites, and stores those for the next time. The websites of private windows must not be stored

---

#### snoozeFormatters.js

**Purpose**: UI text formatting for snooze operations

**Key Features**:
- Modal title formatting (concise)
- Description formatting (detailed)
- Operation count labels (compact for buttons)
- Restoration mode descriptions
- What snoozed a tab (`formatSnoozeReason`). The stored `snoozeReason` is for the program, such as "context_menu_tomorrow": never show it
- Pure functions (no side effects, deterministic)

**When to Use**: For displaying snooze operation summaries in UI

**Example**:
```javascript
import { formatSnoozeTitle, formatSnoozeDescription } from './services/utils/snoozeFormatters.js';

const { operations, summary } = await detectSnoozeOperations([123, 456]);

const title = formatSnoozeTitle({ operations, summary });
// → "Snooze 2 Tabs"

const description = formatSnoozeDescription({ operations, summary });
// → "This will snooze 2 tabs from the current window"
```

**Dependencies**: None (pure functions)

**Exports**: formatSnoozeTitle, formatSnoozeDescription, formatOperationCount, formatRestorationMode, formatSnoozeReason, formatLeftOpen

---

#### snoozedPeriods.js

**Purpose**: What a list of snoozed tabs looks like (`groupSnoozedByPeriod(snoozedTabs)`), in the popup and on the dashboard

**Rules**:
- Periods are calendar days: a tab that wakes at 9 AM is under "Tomorrow" even if that is less than 24 hours away
- The next one is first. The tabs of a snoozed window are one entry (`isWindowSnooze`)

---

#### serialQueue.js

**Purpose**: Runs async tasks one at a time, in the order they were added

**Key Features**:
- A task that fails does not affect the next one; its error goes to its caller
- `ignoreWhileRunning(fn)` is for buttons that create something: the second click of a double click is ignored
- `maxWaitMs` limits how long a task waits for the one before it, for tasks that can hang (closing a tab waits for the user while the page asks "Leave site?")

**When to Use**: When overlapping runs would work on outdated data. The background runs rules one at a time, each on the tabs that the one before left, so that two rules cannot close both copies of a page. It changes the stored rules the same way

**Example**:
```javascript
import { createSerialQueue } from './services/utils/serialQueue.js';

const inTurn = createSerialQueue({ maxWaitMs: 10000 });
inTurn(() => runFirstRule());
await inTurn(() => runSecondRule()); // Starts when the first has ended
```

**Dependencies**: None

**Exports**: createSerialQueue, ignoreWhileRunning

---

### Rule Scheduling (`lib/scheduler.js`)

The rules are the source of truth and Chrome's alarms (`rule-repeat:<id>`, `rule-once:<id>`, `rule-immediate:<id>`) are derived from them.

- **A page never sends all rules to change one.** Its copy may be outdated and would undo what the popup or a rule has changed since. Send `updateRule`, `patchRules` (`updates: [{ id, enabled }, …]` for several rules) or `deleteRule`. `updateRules` replaces everything
- `getTrigger(rule)` says when a rule runs, also for older rules whose trigger has no `type`. `normalizeAction(action)` (`lib/action-validator.js`) does the same for older names of actions
- **Never write `rules` to storage directly in the background.** Use `changeRules(rules => newRules)` in `background-integrated.js`: it stores them, brings the alarms in line and switches off "once" rules whose time has been used. Return new objects; the scheduler compares old and new rules
- Saving rules never runs a rule, unless it was just switched on (repeat) or given a time that has passed (once). Pass `{ runStarted: false }` if not even those may run, as for imports
- **When you change what stored rules mean**, raise `RULES_VERSION` in `lib/migrate-rules.js` and extend `updateOldRules`. It runs once, when the rules are loaded and before any of them can run. Rules that would act on tabs they left alone before are switched off with the mark `switchedOffByUpdate`, and the user is told: a rule that never did anything must not start to close tabs because of an update. Likewise, version 4 has written into each rule what it left alone so far (see ruleProtection.js). `convertOldConditions` reads the forms that early versions wrote, such as `{ eq: ['tab.domain', 'x.com'] }`
- Immediate rules run after a tab was opened, has loaded, or was moved to another window (`onAttached`). Moves that a rule makes do not start them (`applyRules` counts the rules that are running): two rules that want the same tab in different windows would take turns forever. Run rules in the background through `applyRules`
- Templates are added switched off: some of them close tabs, and the user has not seen yet which ones. The health report turns them on: it has shown which tabs they change
- Every time of a "once" rule is used at most once. A time missed while Chrome was closed is made up for at the next start

---

## Quick Reference

| Need to... | Use This Service |
|------------|------------------|
| Select tabs by criteria | `selectTabs` |
| Find the tabs a rule matches | `selectTabsMatchingRule` (in `selectTabs`) |
| Add or change a rule condition | `ruleConditions` |
| Find out what a rule leaves alone | `ruleProtection` |
| Find out if there are too many tabs for a rule | `measureTabLimit` (in `tabLimit.js`) |
| Add a rule template, or a suggestion of the health report | `ruleTemplates`, `healthReport` |
| Offer "Undo" after changing many tabs | `UndoService`, and `undo.js` in pages |
| Find out what a rule did this week | `RuleResultsService` |
| Count opened and closed tabs | `TabHistoryService` |
| Compare stored rules | `isSameValue` (in `sameValue.js`), never `JSON.stringify`: Chrome sorts the fields |
| Detect window vs tab operations | `detectSnoozeOperations` |
| Close/pin/mute tabs | `TabActionsService` |
| Snooze tabs | `SnoozeService` → via `executeSnoozeOperations` |
| Snooze windows | `WindowService` → via `executeSnoozeOperations` |
| Suspend tabs (free memory) | `SuspensionService` |
| List or reopen what was closed | `ClosedTabsService`, and `reopenTabs.js` in pages |
| Find out when a tab was opened | `TabTimeService` |
| Find out how long a tab has played sound, or been silent | `addTabTimes` (`playedFor`, `quietSince`) |
| Find out when a tab was last used | `getLastUse` (in `lastUse.js`), on tabs from `addTabTimes` |
| Group tabs | `groupTabs` |
| Sort tasks, or store their order | `sortTasks` (in `selectTasks`), `reorderTasks` (in `TaskService`) |
| Remove duplicates | `DeduplicationOrchestrator` |
| Decide which copies of a page to close | `selectCopiesToClose` (in `selectDuplicates`) |
| Export/import session | `ExportImportService` |
| Find out which tabs of a backup are missing | `getMissingTabs` (in `ExportImportService`) |
| Open a tab at its old place and in its group | `openTabsInPlace` (in `windowCreation.js`) |
| Schedule auto-backups | `ScheduledExportService` |
| Save a window as a collection | `CaptureWindowService` |
| Add a page to a collection | `addPage` (in `CollectionService`) |
| Open a saved collection | `RestoreCollectionService` |
| Find the note of an open tab | `findSavedTab` (in `TabService`) |
| Keep an open collection up to date | `ProgressiveSyncService` |
| Close a window that may have a collection | `closeWindow` (in `ProgressiveSyncService`) |
| Map a window to folders and tabs | `collectionWindow` |
| Format snooze UI text | `snoozeFormatters` |
| List snoozed tabs by day | `groupSnoozedByPeriod` (in `snoozedPeriods.js`) |
| Show or change the name of a window | `WindowNameService` |
| Describe a rule condition | `describeConditions` (in `conditionFormatter`) |
| Close tabs in a service | `closeTabs` (in `TabActionsService`), with `closedBy` |
| Insert a value into HTML | `escapeHtml` / `safeColor` (in `html.js`) |
| Use a color | A name from `components/theme.css` |
| Show the icon of a page | `getFaviconUrl` (in `favicon.js`) |
| Show, edit or compare a due date | `dueDate` |
| Send a message to the background | `sendMessage` (in `messages.js`) |
| Save a form that edits something | `getChangedFields` (in `changedFields.js`) |
| Show a duration | `formatDuration` (in `duration.js`) |
| Show a dialog on the dashboard | `openDialog` (in `core/dialog.js`) |
| Delete all stored data | `clearAllData` message → `ClearDataService` |
| Change rules in the background | `changeRules` (in `background-integrated.js`) |
| Run async tasks one at a time | `serialQueue` |

## Service Usage Patterns

### Pattern 1: Simple Operation

```javascript
// 1. Select tabs
import { selectTabs } from './services/selection/selectTabs.js';
const tabs = await selectTabs({ grouped: false });

// 2. Execute operation
import { groupTabs } from './services/execution/groupTabs.js';
await groupTabs(tabs.map(t => t.id), { byDomain: true });
```

### Pattern 2: Orchestrated Workflow

```javascript
// 1. Detection
import { detectSnoozeOperations } from './services/selection/detectSnoozeOperations.js';
const { operations, summary } = await detectSnoozeOperations(selectedTabIds);

// 2. Format UI
import { formatSnoozeTitle } from './services/utils/snoozeFormatters.js';
const title = formatSnoozeTitle({ operations, summary });

// 3. Execute via orchestrator
import { executeSnoozeOperations } from './services/execution/executeSnoozeOperations.js';
await executeSnoozeOperations({ operations, snoozeUntil, options });
```

### Pattern 3: Background Processing

```javascript
// Initialize once
import * as SnoozeService from './services/execution/SnoozeService.js';
await SnoozeService.initialize();

// Handle alarms
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name.startsWith('snooze_')) {
    SnoozeService.handleAlarm(alarm);
  }
});
```

---

## Project Overview

TabTaskTick is a Chrome extension for advanced tab management, built with vanilla JavaScript (no frameworks). The extension helps users manage 200+ tabs efficiently with features like snoozing, grouping, bulk operations, and analytics.

## Tech Stack & Constraints

- **Frontend**: Vanilla JavaScript, HTML5, CSS3 (no frameworks)
- **Styling**: Modern CSS with Grid, Flexbox, Custom Properties
- **APIs**: Chrome Extensions Manifest V3 APIs
- **Build**: No build tools needed, direct file loading
- **Storage**: chrome.storage.local for persistence
- **Charts**: Chart.js in `lib/chart.min.js`, exactly as published (`dist/chart.umd.js` of version 4.4.1). Never change or reformat it

## ⚠️ CRITICAL: Chrome Extension Limitations - DO NOT VIOLATE

### NEVER Use Dynamic Imports - They Will CRASH Chrome
**DO NOT USE `import()` or `await import()` ANYWHERE IN THE EXTENSION**

Chrome extensions do NOT support dynamic imports in service workers or content scripts. Using them will cause the extension to crash Chrome entirely, closing all windows.

❌ **NEVER DO THIS:**
```javascript
// This will CRASH Chrome and close all windows
const { groupTabs } = await import('../services/execution/groupTabs.js');
```

✅ **ALWAYS DO THIS:**
```javascript
// Static imports at the top of the file only
import { groupTabs } from '../services/execution/groupTabs.js';
```

### Permissions and Access
- The extension has no host permissions and no `web_accessible_resources`. Keep it that way: host permissions let it read every website, and accessible files let every website see that it is installed
- Never request anything from the internet. The README promises that no data leaves the computer

### Other Critical Rules
- All imports MUST be static and at the top of the file
- Service workers cannot use dynamic module loading
- NEVER modify working production code directly - create parallel implementations
- Test changes incrementally - one small change at a time
- Keep original working files intact until new versions are proven

## The Website

https://tabtasktick.com/ is the branch `gh-pages`: plain HTML, CSS and JavaScript, no build step and no workflow. Its file `CNAME` has the address; without it, GitHub stops answering there. The old address, https://lenulus.github.io/tabtasktick/, leads to the new one. GitHub publishes every push to it right away, so ask the user first.

- It describes what is in the store. With a release that changes rule templates, conditions, permissions, or what is stored and for how long, update `index.html`, `privacy.html` and `changes.html`
- It keeps the promise of the extension: no cookies, no analytics, and nothing from other websites, fonts included
- It is not in `docs/`, because that folder has internal notes, and GitHub would publish them

## Service Pattern Example

```javascript
// WRONG - mixing selection and execution
// popup.js
async function groupTabs() {
  const tabs = await chrome.tabs.query({ groupId: -1 }); // selection
  for (const tab of tabs) {
    // grouping logic here... (execution)
  }
}

// WRONG - duplicate selection logic
// dashboard.js
async function groupTabs() {
  const tabs = await chrome.tabs.query({ groupId: -1 }); // duplicate selection
  // grouping logic here...
}

// RIGHT - separated concerns
// services/selection/selectTabs.js
export async function selectUngroupedTabs(windowId) {
  const tabs = await chrome.tabs.query({ windowId, groupId: -1 });
  return tabs.map(t => t.id);
}

// services/execution/groupTabs.js
export async function groupTabs(tabIds, options) {
  // ONLY execution logic here
  // No selection, just group the provided tabs
}

// popup.js - bulk selection via filtering service
import { selectUngroupedTabs } from '/services/selection/selectTabs.js';
import { groupTabs } from '/services/execution/groupTabs.js';

const tabIds = await selectUngroupedTabs(windowId); // service does filtering
await groupTabs(tabIds, { byDomain: true });

// session.js - user-based selection at UI level
import { groupTabs } from '/services/execution/groupTabs.js';

const selectedTabIds = getCheckedTabs(); // UI tracks what user selected
await groupTabs(selectedTabIds, { byDomain: true });
```

## Async Listener Pattern (CRITICAL)

**NEVER use `async` directly on Chrome API event listeners** - this returns a Promise instead of true/undefined, causing non-deterministic behavior and race conditions.

### The Problem

```javascript
// ❌ WRONG - Returns Promise, causes race conditions
chrome.runtime.onMessage.addListener(async (message, sender, sendResponse) => {
  const result = await someAsyncOperation();
  sendResponse(result);
  return true; // Actually returns Promise.resolve(true) - BREAKS Chrome!
});

// ❌ WRONG - No return value, channel closes immediately
chrome.alarms.onAlarm.addListener(async (alarm) => {
  await handleAlarm(alarm);
  // Channel already closed, async work may be interrupted
});
```

### The Solution: safeAsyncListener

Use the `safeAsyncListener` utility from `/services/utils/listeners.js`:

```javascript
// ✅ CORRECT - For message listeners (need sendResponse)
import { safeAsyncListener } from './services/utils/listeners.js';

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      const result = await someAsyncOperation();
      sendResponse({ success: true, data: result });
    } catch (error) {
      sendResponse({ success: false, error: error.message });
    }
  })();
  return true; // Keeps channel open for async response
});

// ✅ CORRECT - For non-response listeners (alarms, tab events, etc.)
chrome.alarms.onAlarm.addListener(safeAsyncListener(async (alarm) => {
  if (alarm.name.startsWith('snooze_')) {
    await SnoozeService.handleAlarm(alarm);
  } else if (alarm.name === 'scheduled_backup') {
    await ScheduledExportService.handleAlarm(alarm);
  }
}));

// ✅ CORRECT - Tab event listeners
chrome.tabs.onCreated.addListener(safeAsyncListener(async (tab) => {
  await handleTabCreated(tab);
}));

// ✅ CORRECT - With custom error handling
chrome.windows.onRemoved.addListener(safeAsyncListener(async (windowId) => {
  await WindowService.cleanupOrphanedWindowMetadata();
}, {
  errorHandler: (error, context) => {
    console.error('Window cleanup failed:', error, context);
    sendToMonitoring(error);
  },
  logErrors: true
}));
```

### How safeAsyncListener Works

```javascript
export function safeAsyncListener(handler, options = {}) {
  const wrapped = (...args) => {
    // IIFE pattern - executes async code without returning Promise
    (async () => {
      try {
        await handler(...args);
      } catch (error) {
        // Error handling with context
        if (options.logErrors) {
          console.error('Listener error:', error, {
            handlerName: handler.name || 'anonymous',
            argsCount: args.length
          });
        }
        if (options.errorHandler) {
          options.errorHandler(error, context);
        }
      }
    })();
    // Returns undefined (implicit) - correct for non-message listeners
  };

  wrapped.__safeWrapped = true; // Prevents double-wrapping
  return wrapped;
}
```

### When to Use Each Pattern

| Listener Type | Pattern | Why |
|---------------|---------|-----|
| `chrome.runtime.onMessage` | Manual IIFE + `return true` | Needs `sendResponse()` callback |
| `chrome.alarms.onAlarm` | `safeAsyncListener` | No response needed |
| `chrome.tabs.onCreated` | `safeAsyncListener` | No response needed |
| `chrome.tabs.onUpdated` | `safeAsyncListener` | No response needed |
| `chrome.tabs.onRemoved` | `safeAsyncListener` | No response needed |
| `chrome.windows.onRemoved` | `safeAsyncListener` | No response needed |
| `chrome.storage.onChanged` | `safeAsyncListener` | No response needed |

### Detection and Prevention

```bash
# Find violations (should return 0 results)
grep -rn "\.addListener(async" tabtasktick/**/*.js

# Approved pattern
grep -rn "safeAsyncListener" tabtasktick/**/*.js
```

### Reference

- **Phase 1 Implementation**: All async listeners fixed in background-integrated.js
- **Utility**: `/services/utils/listeners.js`
- **Tests**: `/tests/listeners.test.js` (16 tests, all passing)
- **Background**: Architectural remediation work (v1.3.19)

## Listeners on Page Elements

Dashboard views are loaded again and again: after every change, on every visit, and some every 30 seconds. Their container element stays, and only its content is replaced. A listener that is added to the container (or to `window`) with every load therefore runs once more each time, so a click deletes twice and a save reloads the page many times over.

- Attach a listener on the container once, behind a module-level `listenersAttached` flag, as in `tasks-list.js`. Read data such as collections from `state` when the event comes, not from the load that attached it
- Listeners on elements that the load has just created are attached with every load
- After a change to a task call `reloadTasksView()`. There are no window events for this
- The dashboard refreshes the view that is shown every 30 seconds (`refreshData`). That must not close what the user has opened in it: the Rules page has `refreshRulesView` for this, beside `loadRulesView` for a visit
- Do not disable a button while it works: it loses the focus. Ignore the second click instead

## ESLint and Code Quality

### ⚠️ CRITICAL: ESLint "Unused" Warnings Need Manual Verification

**ESLint cannot detect usage in template literals or DOM rendering code.**

When ESLint reports a function or import as "unused", **DO NOT immediately delete it** if it's in a view module (dashboard, popup, sidepanel). You MUST verify with runtime testing.

### Why ESLint Misses Usage

ESLint's static analysis can't detect function calls in:

```javascript
// ❌ ESLint can't see this usage
const html = `<div>${getTimeAgo(date)}</div>`;

// ❌ ESLint can't see this usage
element.innerHTML = 'Status: ' + getTabState(tab);

// ❌ ESLint can't see this usage
const color = tab.groupColor ? getGroupColor(tab.groupColor) : 'default';

// ✅ ESLint CAN see this usage
const result = getTimeAgo(date);
element.textContent = result;
```

### Verification Process

Before removing "unused" imports from view modules:

1. **Search for the function name** in the file: `grep -n "functionName" file.js`
2. **Check for usage in**:
   - Template literals (backticks)
   - String concatenation
   - innerHTML/textContent assignments
   - Conditional expressions in rendering code
3. **Runtime test**: Load the view in the browser and check console for errors
4. **Only delete if**: No grep matches AND no runtime errors

### Example: Lesson Learned (v1.4.0)

In commit d614dd6, we removed these imports as "unused":
```javascript
// Removed as "dead code"
import { getWindowSignature, getTabState, getLastAccessText } from './utils.js';
```

ESLint said they were unused, but they were actually called in template literals:
```javascript
// Line 81 - ESLint didn't see this
const signature = getWindowSignature(windowTabs);

// Line 329 - ESLint didn't see this
html += `<span>${getTabState(tab)}</span>`;
```

Result: **Dashboard "All Tabs" view completely broken at runtime**.

### Safe to Trust ESLint For

ESLint "unused" warnings ARE reliable for:
- Service files (pure logic, no templates)
- Test files (no DOM rendering)
- Background scripts (no UI code)
- Imports that grep shows zero usage

### Tools for Verification

```bash
# Search for function usage (including templates)
grep -rn "functionName" dashboard/modules/views/

# Check if function is called anywhere
rg "functionName\(" --type js

# Runtime test: Open dashboard and check console
# Look for: ReferenceError: functionName is not defined
```

### ESLint Custom Rules

We have custom ESLint rules in `eslint-plugin-local/`:
- `no-async-chrome-listener` - Prevents async listener bugs
- See `eslint-plugin-local/README.md` for details

## Testing

### Unit Tests

```bash
# Run unit tests
npm test

# Run tests in watch mode
npm run test:watch

# Run tests with coverage
npm run test:coverage
```

### E2E Tests with Playwright

**IMPORTANT:** Read `/tabtasktick/tests/e2e/README.md` before writing E2E tests.

Key points:
- Tests within a file **share the same browser context and IndexedDB**
- Each test gets a **new page** but keeps the **same profile**
- Tests run **sequentially** and can build on each other's state. After a failure the rest of the file starts with an empty profile
- Each test file gets a **fresh ephemeral Chrome profile** that's cleaned up after
- Tests use local websites (`tests/e2e/fixtures/pages.js`), never the internet

```bash
# Run all E2E tests
npm run test:e2e

# Run specific test file
npx playwright test tests/e2e/sidepanel-tasks-view.spec.js

# Watch it step by step
E2E_SLOW_MO=250 npx playwright test tests/e2e/sidepanel-tasks-view.spec.js

# Run with debug mode
npx playwright test --debug
```

See the full E2E testing guide: `/tabtasktick/tests/e2e/README.md`

## Development Workflow

1. Identify duplicate/similar logic across files
2. Extract to service in `/lib/services/`
3. Update all callers to use the service
4. Delete the old implementations
5. Test with 200+ tabs scenario
6. Commit with clear message

## Performance Targets

- Popup load: < 100ms
- Tab list render: < 200ms for 200 tabs
- Search response: < 50ms
- Memory usage: < 50MB for 500 tabs
- Dashboard load: < 500ms

## Important Notes

- **NEVER** create duplicate implementations
- **ALWAYS** extract shared logic to services
- **DELETE** dead code immediately
- Test with 200+ tabs to ensure performance
- Keep accessibility in mind (keyboard navigation, ARIA)
- Follow existing code style (2-space indent, semicolons)
- Document complex logic with comments
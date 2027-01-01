# Backlog

Ideas that are wanted, but not started. Remove an idea once it is done.

## Suggest more time for rules whose tabs are reopened

**Idea:** "You reopened 5 tabs that this rule closed. Give it more time?" Tab health on the Overview page, or the rule itself on the Rules Engine page, offers a longer time, such as 14 days in place of 7. Nothing changes until the user clicks.

**Why:** All suggestions use fixed times and numbers. This would be the first one that comes from what the user does. A rule that closes the wrong tabs is more likely to be switched off than adjusted.

**What is there:**
- The list of closed tabs knows which rule has closed each tab (`ClosedTabsService`, `closedBy.ruleId`), but an entry is gone once its tab is reopened
- `RuleResultsService` stores what each rule did, per day, for seven days

**What is needed:**
- Count reopened tabs for each rule, for example as one more number in `RuleResultsService`. It starts at zero, so there is nothing to suggest at first
- A new kind of suggestion: today each one is a rule template, and turns that rule on. This one changes a rule that is on already
- "Undo", which sets the old time again
- Texts in all seven languages, and tests

**To decide:**
- How many reopened tabs are enough, and in how many days? Perhaps also as a share of what the rule has closed
- Does "Undo" right after a rule was turned on count, or only tabs that were reopened later? "Reopen All" is one decision, not one for each tab
- Which time does it change if a rule has several, or none, such as one that closes duplicates?
- What does it offer if the tabs are all from one website: more time, or to leave that website alone?

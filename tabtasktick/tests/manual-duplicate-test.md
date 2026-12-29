# Manual Test for Duplicate Detection with URL Parameters

## Test Scenarios

### 1. Basic Duplicate Detection
Open these tabs and verify they are detected as duplicates:
- https://example.com/page
- https://example.com/page?utm_source=google
- https://example.com/page?utm_source=facebook&utm_campaign=test
- https://example.com/page#section1
- https://example.com/page#section2

**Expected**: All 5 tabs should be shown when filtering by "Duplicates"

### 2. Different Pages Should Not Be Duplicates
Open these tabs:
- https://example.com/page1
- https://example.com/page2
- https://example.com/page?id=1
- https://example.com/page?id=2

**Expected**: These should NOT be shown as duplicates

### 3. Quick Actions - Close Duplicates
1. Open multiple tabs of the same page with different parameters:
   - https://github.com/user/repo
   - https://github.com/user/repo?utm_source=google
   - https://github.com/user/repo/
   - https://github.com/user/repo#installation

2. Click the "Close Duplicates" quick action

**Expected**: Only one tab should remain: a pinned one, or else the one you are looking at, or else the first one

### 4. Rules Engine - Duplicate Detection
1. Create a rule:
   - Condition: "Is Duplicate"
   - Action: "Close tab"

2. Open tabs with parameters as in Test 1

3. Run the rule manually

**Expected**: Only one tab should remain, as in Test 3

### 5. Statistics Count
1. Open 3 tabs of https://stackoverflow.com/questions/123456 with different tracking parameters
2. Check the Overview page statistics

**Expected**: Should show "2 duplicates" (not counting the copy that stays)
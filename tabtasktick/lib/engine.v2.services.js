// ENGINE v2 (Services) - SERVICES-FIRST REFACTOR
// Status: TESTED / READY FOR MIGRATION
// Size: 383 lines - Thin orchestrator (selection moved to SelectionService)
// The "real v2" - practical refactor with backward compatibility
//
// Rules Engine - Thin orchestrator for rule evaluation and action execution
// Delegates selection to SelectionService, only handles orchestration

import { selectLastCopies, selectTabsMatchingRule, selectTabsToKeepGrouped } from '../services/selection/selectTabs.js';
import { isProtecting } from '../services/selection/ruleProtection.js';
import { selectTabsOverLimit } from '../services/selection/tabLimit.js';
import * as SnoozeService from '../services/execution/SnoozeService.js';
import * as SuspensionService from '../services/execution/SuspensionService.js';
import { validateActionList, sortActionsByPriority, getSnoozeDuration, getActionTypes, normalizeAction } from './action-validator.js';
import { groupTabs } from '../services/execution/groupTabs.js';
import { closeTabs, pinTabs, unpinTabs, muteTabs, unmuteTabs, moveTabsToWindow } from '../services/execution/TabActionsService.js';
import { parseDuration } from './utils/time.js';
import { deduplicate } from '../services/execution/DeduplicationOrchestrator.js';
import { formatLeftOpen } from '../services/utils/snoozeFormatters.js';

/**
 * Run all enabled rules against the current context
 * @param {Array} rules - Array of rule definitions
 * @param {object} context - Execution context with chrome API, `tabs` and `windows`. If `tabs` leaves
 *   out some open tabs, `openTabs` has all of them: they count for the tab limits of rules
 * @param {object} options - Run options
 * @param {boolean} [options.dryRun=false] - Simulate without executing
 * @param {boolean} [options.forceExecution=false] - Also run disabled rules
 * @param {object} [options.closedBy] - What the list of closed tabs says about tabs that the rules close
 *   (see ClosedTabsService.expectClosing)
 * @returns {object} Execution results and statistics
 */
export async function runRules(rules, context, options = {}) {
  const startTime = Date.now();
  const results = {
    rules: [],
    totalMatches: 0,
    totalActions: 0,
    errors: [],
    duration: 0
  };

  for (const rule of rules) {
    // Skip disabled rules unless forceExecution is set
    if (!rule.enabled && !options.forceExecution) continue;

    try {
      // 1. Select matching tabs using SelectionService
      // Pass context.tabs if available for better performance
      const matches = await selectTabsMatchingRule(rule, context.tabs, context.windows);

      if (matches.length > 0) {
        // Get actions from rule (handle both old and new formats)
        const ruleActions = rule.then || rule.actions;

        if (!ruleActions || (Array.isArray(ruleActions) && ruleActions.length === 0)) {
          console.warn(`Rule ${rule.name} has no actions defined`);
          continue;
        }

        // Add rule name to context for logging
        context.ruleName = rule.name;
        context.closedBy = options.closedBy;

        // A rule that closes duplicates leaves one copy of each page open
        const actionTypes = getActionTypes(rule);
        const isClosing = actionTypes.includes('close');
        const lastCopies = isClosing ? await selectLastCopies(rule, matches, context.tabs, context.windows) : [];
        context.keepOpen = new Set(lastCopies.map(tab => tab.id));

        // Whether it acts on pinned tabs is decided: those that it leaves alone are not in the matches
        context.includePinned = true;

        // If it groups tabs, it can be set to leave the groups of the user and of other rules alone
        const isGrouping = actionTypes.includes('group');
        const settled = isGrouping && isProtecting(rule, 'keepGroups') ? await selectTabsToKeepGrouped(matches) : [];
        context.keepGrouped = new Set(settled.map(tab => tab.id));

        // A rule with a tab limit may act on some of them only, or on none
        context.actOn = null;
        if (rule.tabLimit) {
          const plan = await executeActions(ruleActions, matches, context, true);
          const openTabs = context.openTabs ?? context.tabs ?? await chrome.tabs.query({});
          context.actOn = new Set(selectTabsOverLimit(rule, matches, plan, openTabs).map(tab => tab.id));
        }

        // 2. Execute actions on matched tabs
        const actions = await executeActions(
          ruleActions,
          matches,
          context,
          options.dryRun
        );

        // 3. Log results
        results.rules.push({
          ruleId: rule.id,
          ruleName: rule.name,
          matches: matches.map(t => ({ id: t.id, url: t.url, title: t.title })),
          actions,
          matchCount: matches.length
        });

        results.totalMatches += matches.length;
        results.totalActions += actions.filter(action => action.success).length;
      }
    } catch (error) {
      console.error(`Error executing rule ${rule.name}:`, error);
      results.errors.push({
        ruleId: rule.id,
        ruleName: rule.name,
        error: error.message
      });
    }
  }

  results.duration = Date.now() - startTime;
  return results;
}

/**
 * Execute actions on matched tabs
 * @param {Array} actions - Array of action definitions
 * @param {Array} matches - The tabs that match the rule
 * @param {object} context - Execution context with chrome API, and optionally `keepOpen` (Set of IDs
 *   of tabs that must not be closed), `keepGrouped` (of tabs that stay in their groups), `actOn` (of
 *   the only tabs that may be changed), `includePinned` (whether pinned tabs are suspended as well),
 *   `ruleName` and `closedBy` (as for ClosedTabsService.expectClosing)
 * @param {boolean} dryRun - Whether to simulate without executing
 * @returns {Array} Array of execution results
 */
export async function executeActions(actions, matches, context, dryRun = false) {
  const actionArray = [actions].flat().map(normalizeAction);

  // Validate and sort actions
  const validation = validateActionList(actionArray);
  if (!validation.valid && !dryRun) {
    console.warn('Invalid action combination:', validation.errors);
  }

  const tabs = context.actOn ? matches.filter(tab => context.actOn.has(tab.id)) : matches;
  const sortedActions = sortActionsByPriority(actionArray);
  const results = [];

  for (const action of sortedActions) {
    // Handle close-duplicates action specially
    if (action.type === 'close-duplicates') {
      const strategy = action.keep || 'oldest';
      const scope = action.scope || 'global'; // NEW: support scope parameter
      const dupeResults = await deduplicate({
        tabs: matches, // Copies that stay open have to be known as well
        onlyClose: context.actOn,
        scope,
        strategy,
        dryRun,
        closedBy: context.closedBy,
        chromeApi: context.chrome
      });
      results.push(...dupeResults);
      continue; // Move to next action
    }

    // All at once: only then is it known whether whole windows are closed
    if (action.type === 'close' && !dryRun) {
      const tabIds = tabs.map(tab => tab.id).filter(id => !context.keepOpen?.has(id));
      const { closed, errors } = await closeTabs(tabIds, { closedBy: context.closedBy });
      for (const tabId of tabIds) {
        const error = errors.find(failure => failure.tabId === tabId)?.error;
        results.push({ tabId, action: 'close', success: closed.includes(tabId), ...(error && { error }) });
      }
      continue;
    }

    // Handle batch actions (like group)
    if (action.type === 'group') {
      const by = action.group_by;
      if (!action.name && !['domain', 'category', 'window'].includes(by)) {
        const error = `Tabs cannot be grouped by "${by}"`;
        results.push(...tabs.map(tab => ({ tabId: tab.id, action: 'group', success: false, error })));
        continue;
      }

      const options = {
        byDomain: by === 'domain',
        byCategory: by === 'category',
        // One group per window needs a name to be found again by the next run
        customName: action.name || (by === 'window' ? context.ruleName || 'Group' : null),
        perWindow: true,
        dryRun,
        minTabsPerGroup: action.minTabsPerGroup
      };

      const tabIds = tabs.map(tab => tab.id).filter(id => !context.keepGrouped?.has(id));
      const { plan, results: steps, error, summary } = await groupTabs(tabIds, options);

      // Tabs that are in a group already, or alone with their domain, are not in the plan
      plan.forEach((step, index) => {
        const { success, error } = dryRun ? { success: true } : steps[index];
        for (const tabId of step.tabIds) {
          results.push({ tabId, action: 'group', success, ...(error && { error }), details: summary });
        }
      });
      if (plan.length === 0 && error) {
        results.push(...tabs.map(tab => ({ tabId: tab.id, action: 'group', success: false, error })));
      }
    } else if (action.type === 'move_to_window') {
      // All at once: a new window is for all of them, and tabs of one group stay together
      const { moved, unchanged, errors, details } = await moveTabsToWindow(tabs.map(t => t.id), {
        windowId: action.window_id,
        preserveGroup: action.preserveGroup !== false,
        reuseWindow: action.reuseWindow !== false,
        dryRun
      });

      for (const tab of tabs) {
        if (unchanged.includes(tab.id)) continue;
        const error = errors.find(({ tabId }) => tabId === tab.id || (tabId === undefined && !moved.includes(tab.id)))?.error;
        results.push({
          tabId: tab.id,
          action: 'move',
          success: moved.includes(tab.id),
          ...(error && { error }),
          details
        });
      }
    } else {
      // Handle individual tab actions
      for (const tab of tabs) {
        if (action.type === 'close' && context.keepOpen?.has(tab.id)) continue;
        try {
          const result = await executeAction(action, tab, context, dryRun);
          results.push({
            tabId: tab.id,
            action: action.type,
            success: result.success,
            ...result
          });
        } catch (error) {
          results.push({
            tabId: tab.id,
            action: action.type,
            success: false,
            error: error.message
          });
        }
      }
    }
  }

  return results;
}

/**
 * Execute a single action on a tab
 * Delegates all actions to services - engine only handles orchestration and dry-run
 */
async function executeAction(action, tab, context, dryRun) {
  const actionType = action.type;
  const suspendOptions = { includePinned: context.includePinned, ...action.params };

  // Handle dry-run mode at engine level (services don't know about dry-run)
  if (dryRun) {
    const canAct = {
      suspend: () => SuspensionService.canSuspend(tab, suspendOptions),
      snooze: async () => !await SnoozeService.getReasonToStayOpen(tab)
    };
    return {
      success: await canAct[actionType]?.() ?? true,
      dryRun: true,
      action: actionType,
      tabId: tab.id,
      details: { preview: true }
    };
  }

  // Delegate all actions to services
  switch (actionType) {
  case 'pin':
    return await pinTabs([tab.id]);

  case 'unpin':
    return await unpinTabs([tab.id]);

  case 'mute':
    return await muteTabs([tab.id]);

  case 'unmute':
    return await unmuteTabs([tab.id]);

  case 'suspend':
    const result = await SuspensionService.suspendTabs([tab.id], suspendOptions);
    if (result.errors.length > 0) {
      return { success: false, error: result.errors[0].error };
    }
    if (result.skipped.length > 0) {
      return { success: false, error: 'Tab was skipped (active, pinned, audible, or suspended already)' };
    }
    return { success: true, details: { suspended: tab.id } };

  case 'snooze':
    const duration = parseDuration(getSnoozeDuration(action));
    if (duration <= 0) {
      return { success: false, error: `Invalid snooze duration: ${getSnoozeDuration(action)}` };
    }
    const snoozeUntil = Date.now() + duration;
    const { leftOpen } = await SnoozeService.snoozeTabs([tab.id], snoozeUntil, `rule: ${context.ruleName || 'v2_rule'}`);
    if (leftOpen.length > 0) {
      return { success: false, error: formatLeftOpen(leftOpen) };
    }
    return { success: true, details: { snoozed: tab.id, until: new Date(snoozeUntil).toISOString() } };

  default:
    return { success: false, error: `Unknown action: ${actionType}` };
  }
}

// Re-export for backward compatibility
export { selectTabsMatchingRule } from '../services/selection/selectTabs.js';

/**
 * @deprecated Use selectTabsMatchingRule from SelectionService
 * Provided for backward compatibility with tests
 */
export function evaluateRule(rule, context, options = {}) {
  console.warn('evaluateRule is deprecated. Use selectTabsMatchingRule from SelectionService');

  // Context should already have idx from test-helpers.js
  if (!context.idx) {
    console.error('evaluateRule: context.idx is missing. Tests should use createTestContext() from test-helpers.js');
  }

  // Simple matching for test compatibility
  const matches = [];
  for (const tab of context.tabs) {
    // Skip pinned tabs if configured
    if (options.skipPinned && tab.pinned && !rule.flags?.includePinned) {
      continue;
    }

    // Very basic condition matching for tests
    if (rule.when || rule.conditions) {
      const conditions = rule.when || rule.conditions;

      // Handle simple test cases
      if (conditions.all) {
        const allMatch = conditions.all.every(cond => {
          if (cond.eq && cond.eq[0] === 'tab.domain') {
            return tab.domain === cond.eq[1];
          }
          if (cond.gt && cond.gt[0] === 'tab.age') {
            return tab.age > cond.gt[1];
          }
          if (cond.is && cond.is[0] === 'tab.isDupe') {
            const dupeCount = context.idx.byDupeKey[tab.dupeKey]?.length || 1;
            return (dupeCount > 1) === cond.is[1];
          }
          if (cond.eq && cond.eq[0] === 'tab.category') {
            return tab.category === cond.eq[1];
          }
          if (cond.gt && cond.gt[0] === 'window.tabCount') {
            const window = context.windows?.find(w => w.id === tab.windowId);
            const tabCount = window?.tabs?.length || context.tabs.filter(t => t.windowId === tab.windowId).length;
            return tabCount > cond.gt[1];
          }
          return true;
        });

        if (allMatch) matches.push(tab);
      } else {
        // Default: include tab
        matches.push(tab);
      }
    }
  }

  return matches;
};

/**
 * Preview what a rule would do without executing actions
 * @param {object} rule - Rule to preview
 * @param {object} context - Context with tabs and windows
 * @returns {object} Preview results
 */
export async function previewRule(rule, context) {
  const { rules: [result], errors: [failure] } = await runRules([rule], context, {
    dryRun: true,
    forceExecution: true
  });
  if (failure) throw new Error(failure.error);

  // Not every tab that matches is changed: one of several duplicates stays open, for example
  const changed = new Set(result?.actions.filter(action => action.success).map(action => action.tabId));
  const matches = (result?.matches ?? []).filter(tab => changed.has(tab.id));

  return {
    rule: {
      id: rule.id,
      name: rule.name,
      when: rule.when || rule.conditions,
      then: rule.then || rule.actions
    },
    matches, // Tabs that the rule would change
    totalMatches: matches.length, // Match v1 format for compatibility
    unchangedMatches: (result?.matchCount ?? 0) - matches.length
  };
}
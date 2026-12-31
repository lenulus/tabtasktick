// Action Validator for Rules Engine 2.0
// Handles validation of action compatibility and mutual exclusivity

import { getNextWeekend, parseDuration } from './utils/time.js';

/**
 * Action categories define compatibility groups
 * - terminal: Actions that end tab lifecycle (cannot combine with anything)
 * - state: Actions that modify tab state (can combine with each other)
 * - organizational: Actions that reorganize tabs (can combine with state)
 * - deferral: Actions that defer tab handling (limited combinations)
 * - memory: Actions that free memory (can combine with state and organizational)
 */
const ACTION_CATEGORIES = {
  terminal: ['close', 'close-duplicates'],
  state: ['pin', 'unpin', 'mute', 'unmute'],
  organizational: ['group', 'move_to_window'],
  deferral: ['snooze'],
  memory: ['suspend']
};

/**
 * Explicit compatibility rules for special cases
 */
const SPECIAL_RULES = {
  // Pin/unpin are mutually exclusive
  pin: { excludes: ['unpin'] },
  unpin: { excludes: ['pin'] },

  // Mute/unmute are mutually exclusive
  mute: { excludes: ['unmute'] },
  unmute: { excludes: ['mute'] },

  // Pinned tabs are never suspended
  suspend: { excludes: ['pin'] },

  // Close has no parameters
  close: { allowsWith: [] }
};

/**
 * Get the category of an action
 */
export function getActionCategory(actionType) {
  for (const [category, actions] of Object.entries(ACTION_CATEGORIES)) {
    if (actions.includes(actionType)) {
      return category;
    }
  }
  return null;
}

/**
 * Check if two specific actions are compatible
 */
export function areActionsCompatible(action1, action2) {
  // Same action is not compatible
  if (action1 === action2) {
    return false;
  }
  
  // Check special exclusion rules
  const rules1 = SPECIAL_RULES[action1];
  if (rules1?.excludes?.includes(action2)) {
    return false;
  }
  
  const rules2 = SPECIAL_RULES[action2];
  if (rules2?.excludes?.includes(action1)) {
    return false;
  }
  
  // Get categories
  const category1 = getActionCategory(action1);
  const category2 = getActionCategory(action2);
  
  // Terminal actions are incompatible with everything
  if (category1 === 'terminal' || category2 === 'terminal') {
    return false;
  }
  
  // Deferral actions have limited compatibility
  if (category1 === 'deferral' || category2 === 'deferral') {
    // Check special rules for deferral actions
    if (category1 === 'deferral' && SPECIAL_RULES[action1]?.allowsWith?.includes(action2)) {
      return true;
    }
    if (category2 === 'deferral' && SPECIAL_RULES[action2]?.allowsWith?.includes(action1)) {
      return true;
    }
    // Otherwise, deferral actions can't combine
    return false;
  }
  
  // State and organizational actions can generally combine
  return true;
}

/**
 * Validate a list of actions for compatibility
 * @param {Array} actions - Array of action objects with 'type' property
 * @returns {Object} Validation result with 'valid' boolean and optional 'errors' array
 */
export function validateActionList(actions) {
  const errors = [];
  const actionTypes = actions.map(a => a.type);
  
  // Check for empty actions
  if (actions.length === 0) {
    return { valid: true };
  }
  
  // Check for duplicate actions
  const uniqueTypes = new Set(actionTypes);
  if (uniqueTypes.size !== actionTypes.length) {
    errors.push('Duplicate actions are not allowed');
  }
  
  // Check compatibility between all pairs
  for (let i = 0; i < actions.length; i++) {
    for (let j = i + 1; j < actions.length; j++) {
      if (!areActionsCompatible(actions[i].type, actions[j].type)) {
        errors.push(`Actions "${actions[i].type}" and "${actions[j].type}" are incompatible`);
      }
    }
  }
  
  // Check for terminal actions with other actions
  const hasTerminal = actions.some(a => getActionCategory(a.type) === 'terminal');
  if (hasTerminal && actions.length > 1) {
    errors.push('Terminal actions (close) cannot be combined with other actions');
  }
  
  return {
    valid: errors.length === 0,
    errors: errors.length > 0 ? errors : undefined
  };
}

/**
 * Get available action types that can be added to existing actions
 * @param {Array} currentActions - Array of current action objects
 * @returns {Array} Array of action types that can be added
 */
export function getCompatibleActions(currentActions) {
  const allActionTypes = Object.values(ACTION_CATEGORIES).flat();
  
  if (currentActions.length === 0) {
    return allActionTypes;
  }
  
  // If there's a terminal action, no more actions can be added
  const hasTerminal = currentActions.some(a => getActionCategory(a.type) === 'terminal');
  if (hasTerminal) {
    return [];
  }
  
  // Filter compatible actions
  return allActionTypes.filter(actionType => {
    // Check if this action is compatible with all current actions
    return currentActions.every(currentAction => 
      areActionsCompatible(actionType, currentAction.type)
    );
  });
}

/**
 * Get a human-readable description of why actions are incompatible
 */
export function getIncompatibilityReason(action1, action2) {
  const category1 = getActionCategory(action1);
  const category2 = getActionCategory(action2);
  
  if (category1 === 'terminal' || category2 === 'terminal') {
    return 'Close action cannot be combined with other actions';
  }
  
  const rules1 = SPECIAL_RULES[action1];
  if (rules1?.excludes?.includes(action2)) {
    return `${action1} and ${action2} are mutually exclusive`;
  }
  
  if ((category1 === 'deferral' || category2 === 'deferral') && 
      !SPECIAL_RULES[action1]?.allowsWith?.includes(action2) &&
      !SPECIAL_RULES[action2]?.allowsWith?.includes(action1)) {
    return 'Deferral actions have limited compatibility';
  }
  
  return 'These actions are incompatible';
}

/**
 * Sort actions by execution priority
 * @param {Array} actions - Array of action objects
 * @returns {Array} Sorted array of actions
 */
export function sortActionsByPriority(actions) {
  const priority = {
    state: 1,        // First: modify state
    organizational: 2, // Second: reorganize
    memory: 3,       // Third: suspend, which gives the tab a new ID
    deferral: 4,     // Fourth: defer/backup
    terminal: 5      // Last: destroy
  };
  
  return [...actions].sort((a, b) => {
    const categoryA = getActionCategory(a.type);
    const categoryB = getActionCategory(b.type);
    return (priority[categoryA] || 999) - (priority[categoryB] || 999);
  });
}

/**
 * Brings an action into the form that the rule editor writes. Rules from older versions and rules
 * written as JSON use other names for the same things.
 *
 * @param {object} action - Such as `{ action: 'group', by: 'domain' }`
 * @returns {object} The same action, such as `{ type: 'group', group_by: 'domain' }`
 */
export function normalizeAction(action) {
  const { action: name, by, groupBy, groupName, windowId, to, snoozeMinutes, duration, ...normalized } = action;
  normalized.type ||= name;

  if (normalized.type === 'snooze') {
    const snoozeFor = duration ?? (snoozeMinutes && `${snoozeMinutes}m`);
    if (snoozeFor) normalized.for ??= snoozeFor;
  } else if (normalized.type === 'group') {
    if (groupName) normalized.name ??= groupName;
    normalized.group_by = by ?? groupBy ?? normalized.group_by;
    if (!normalized.group_by && !normalized.name) normalized.group_by = 'domain';
    if (!normalized.group_by) delete normalized.group_by;
  } else if (normalized.type === 'move' || normalized.type === 'move_to_window') {
    const target = windowId ?? to ?? normalized.window_id;
    normalized.window_id = target ?? (normalized.type === 'move_to_window' ? 'new' : undefined);
    normalized.type = 'move_to_window';
  } else if (normalized.type === 'discard') {
    normalized.type = 'suspend';
  }
  return normalized;
}

/**
 * What a rule does, as the types of its actions
 * @param {object} rule - Rule, also of an older version
 * @returns {string[]} Such as `['pin', 'group']`
 */
export function getActionTypes(rule) {
  return [rule.then || rule.actions || []].flat().map(action => normalizeAction(action).type);
}

/**
 * Whether a rule closes tabs
 * @param {object} rule - Rule, also of an older version
 * @returns {boolean}
 */
export function closesTabs(rule) {
  return getActionTypes(rule).some(type => ['close', 'close-duplicates'].includes(type));
}

/**
 * How long a snooze action snoozes, as a duration such as '3d'.
 *
 * Older versions of the rule editor saved this as `until`. If an action has both, `until` is what
 * the user chose last: templates come with `for`, and editing one added `until`.
 *
 * @param {object} action - Snooze action
 * @returns {string|number} Duration for parseDuration
 */
export function getSnoozeDuration(action) {
  return action.until || action.for || '1h';
}

/** Whether a snooze action snoozes until the weekend, whatever day it is: `{ type: 'snooze', until: 'weekend' }` */
export function isUntilWeekend(action) {
  return action.until === 'weekend';
}

/**
 * When the tabs of a snooze action come back
 *
 * @param {object} action - Snooze action
 * @param {number} [now] - When they are snoozed
 * @returns {number|null} Timestamp, or null if the duration cannot be read
 */
export function getSnoozeEnd(action, now = Date.now()) {
  if (isUntilWeekend(action)) return getNextWeekend(now);
  const duration = parseDuration(getSnoozeDuration(action));
  return duration > 0 ? now + duration : null;
}

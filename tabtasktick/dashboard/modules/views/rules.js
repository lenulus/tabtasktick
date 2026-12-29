// Rules View Module
// Handles the rules management view with rule creation, editing, and testing

import state from '../core/state.js';
import { showNotification } from '../core/shared-utils.js';
import { openDialog, closeDialog } from '../core/dialog.js';
import { ConditionsBuilder } from '../../../lib/conditions-builder.js';
import {
  validateActionList,
  getCompatibleActions,
  sortActionsByPriority,
  getSnoozeDuration,
  normalizeAction
} from '../../../lib/action-validator.js';
import { getTrigger } from '../../../lib/scheduler.js';
import { splitDuration } from '../../../lib/utils/time.js';
import { isGroup, simplifyConditions } from '../../../services/selection/ruleConditions.js';
import { formatActionCounts } from '../../../services/utils/activityFormatter.js';
import { t, tPlural } from '../../../services/utils/i18n.js';
import { escapeHtml } from '../../../services/utils/html.js';
import { getFaviconUrl } from '../../../services/utils/favicon.js';
import { sendMessage } from '../../../services/utils/messages.js';
import { getChangedFields } from '../../../services/utils/changedFields.js';

/** Show the rules as the background has them */
async function refreshRules() {
  state.set('currentRules', await sendMessage({ action: 'getRules' }) || []);
  updateRulesUI();
}

/**
 * Has the background change the rules, and shows them as they are now: a "once" rule whose time has
 * passed stays off. Only the change is sent, because the rules here can be older than those in the
 * background.
 *
 * @returns {Promise<boolean>} Whether it worked. If not, the user has been told
 */
async function changeRules(message, doneText) {
  try {
    const { timePassed } = await sendMessage(message);
    await refreshRules();
    if (timePassed) showNotification(t('common_ruleTimePassed'), 'warning');
    if (doneText) showNotification(doneText, 'success');
    return true;
  } catch (error) {
    console.error(`${message.action} failed:`, error);
    updateRulesUI(); // Switches and order as they were
    showNotification(t('dashboard_rules_changeFailed', error.message), 'error');
    return false;
  }
}

let isWatchingRules = false;

/** Keep the list up to date: the background switches a "once" rule off when it has run */
function watchRules() {
  if (isWatchingRules) return;
  isWatchingRules = true;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.rules) return;
    state.set('currentRules', changes.rules.newValue || []);
    updateRulesUI();
  });
}

export async function loadRulesView() {
  console.log('Loading rules view...');
  watchRules();

  try {
    // Initialize sample rules (not auto-enabled)
    state.set('sampleRules', getSampleRules());

    await refreshRules();
    setupRulesEventListeners();

  } catch (error) {
    console.error('Failed to load rules:', error);
  }
}

function getSampleRules() {
  return [
    {
      id: 'sample_1',
      name: 'Close duplicate tabs',
      description: 'Automatically close duplicate tabs globally, keeping the oldest one',
      enabled: false,
      when: {
        all: [
          { subject: 'duplicate', operator: 'is', value: true }
        ]
      },
      then: [
        { type: 'close-duplicates', keep: 'oldest', scope: 'global' }
      ],
      trigger: { type: 'immediate' },
      priority: 1,
    },
    {
      id: 'sample_2',
      name: 'Keep newest duplicate per window',
      description: 'When opening a duplicate tab, close the older one in the same window (keeps your current tab)',
      enabled: false,
      when: {
        all: [
          { subject: 'duplicate', operator: 'is', value: true }
        ]
      },
      then: [
        { type: 'close-duplicates', keep: 'newest', scope: 'per-window' }
      ],
      trigger: { type: 'immediate' },
      priority: 2,
    },
    {
      id: 'sample_3',
      name: 'Group tabs by domain',
      description: 'Group tabs from the same domain when you have 3 or more',
      enabled: false,
      when: {
        all: [
          { subject: 'domainCount', operator: 'gte', value: 3 }
        ]
      },
      then: [
        { type: 'group', group_by: 'domain' }
      ],
      trigger: { type: 'immediate' },
      priority: 3,
    },
    {
      id: 'sample_4',
      name: 'Snooze inactive articles',
      description: 'Snooze articles you have not looked at for 30 minutes',
      enabled: false,
      when: {
        all: [
          {
            any: [
              { subject: 'domain', operator: 'contains', value: 'medium.com' },
              { subject: 'domain', operator: 'contains', value: 'dev.to' },
              { subject: 'domain', operator: 'contains', value: 'hackernews' },
              { subject: 'domain', operator: 'contains', value: 'reddit.com' }
            ]
          },
          { subject: 'last_access', operator: 'gt', value: '30m' },
          { subject: 'active', operator: 'is', value: false }
        ]
      },
      then: [
        { type: 'snooze', for: '24h' }
      ],
      trigger: { type: 'repeat', repeat_every: '15m' },
      priority: 4,
    },
    {
      id: 'sample_5',
      name: 'Clean up inactive Chrome pages',
      description: 'Close Chrome internal pages you have not looked at for 30 minutes',
      enabled: false,
      when: {
        all: [
          { subject: 'url', operator: 'regex', value: '^chrome://(extensions|downloads|settings|flags|history|bookmarks|newtab)' },
          { subject: 'last_access', operator: 'gt', value: '30m' },
          { subject: 'active', operator: 'is', value: false }
        ]
      },
      then: [
        { type: 'close' }
      ],
      trigger: { type: 'repeat', repeat_every: '15m' },
      priority: 5,
    },
    {
      id: 'sample_6',
      name: 'Close inactive social media tabs',
      description: 'Close social media tabs you have not looked at for 60 minutes',
      enabled: false,
      when: {
        all: [
          { subject: 'category', operator: 'in', value: ['social'] },
          { subject: 'last_access', operator: 'gt', value: '60m' },
          { subject: 'active', operator: 'is', value: false }
        ]
      },
      then: [
        { type: 'close' }
      ],
      trigger: { type: 'repeat', repeat_every: '15m' },
      priority: 6,
    },
    {
      id: 'sample_7',
      name: 'Group shopping tabs together',
      description: 'Automatically group all shopping sites into one tab group',
      enabled: false,
      when: {
        all: [
          { subject: 'category', operator: 'in', value: ['shopping'] }
        ]
      },
      then: [
        { type: 'group', name: 'Shopping' }
      ],
      trigger: { type: 'immediate' },
      priority: 6,
    },
    {
      id: 'sample_8',
      name: 'Discard memory-heavy video tabs',
      description: 'Discard video streaming tabs after 30 minutes of inactivity',
      enabled: false,
      when: {
        all: [
          {
            any: [
              { subject: 'domain', operator: 'contains', value: 'youtube.com' },
              { subject: 'domain', operator: 'contains', value: 'netflix.com' },
              { subject: 'domain', operator: 'contains', value: 'twitch.tv' },
              { subject: 'domain', operator: 'contains', value: 'spotify.com' }
            ]
          },
          { subject: 'last_access', operator: 'gt', value: '30m' },
          { subject: 'active', operator: 'is', value: false }
        ]
      },
      then: [
        { type: 'discard' }
      ],
      trigger: { type: 'repeat', repeat_every: '30m' },
      priority: 8,
    }
  ];
}

let latestUpdate = 0;

export async function updateRulesUI() {
  const rulesList = document.getElementById('rulesList');
  const emptyState = document.getElementById('rulesEmptyState');

  // Show/hide empty state
  const rules = state.get('currentRules') || [];
  if (rules.length === 0) {
    emptyState.style.display = 'flex';
    rulesList.style.display = 'none';
  } else {
    emptyState.style.display = 'none';
    rulesList.style.display = 'block';

    // Sort rules by priority
    const currentRules = state.get('currentRules') || [];
    console.log('Current rules in updateRulesUI:', currentRules);

    // Ensure currentRules is an array
    if (!Array.isArray(currentRules)) {
      console.error('currentRules is not an array:', currentRules);
      return;
    }

    const sortedRules = [...currentRules].sort((a, b) => (a.priority || 999) - (b.priority || 999));

    // Creating the cards takes a moment. If the rules changed meanwhile, the later update wins.
    const update = ++latestUpdate;
    const ruleCards = await Promise.all(sortedRules.map(createRuleCard));
    if (update !== latestUpdate) return;
    rulesList.replaceChildren(...ruleCards);
  }

  // Update sample rules in dropdown
  updateSampleRulesDropdown();
}

async function createRuleCard(rule) {
  const card = document.createElement('div');
  card.className = `rule-card ${!rule.enabled ? 'disabled' : ''}`;
  card.dataset.ruleId = rule.id;
  card.draggable = false; // Will be set dynamically on mousedown

  // Get trigger info HTML asynchronously
  const triggerInfoHTML = await getTriggerInfoHTML(rule);

  card.innerHTML = `
    <div class="rule-header">
      <div class="rule-drag-handle" title="${t('dashboard_rules_dragToReorder')}">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor">
          <circle cx="9" cy="5" r="1"></circle>
          <circle cx="9" cy="12" r="1"></circle>
          <circle cx="9" cy="19" r="1"></circle>
          <circle cx="15" cy="5" r="1"></circle>
          <circle cx="15" cy="12" r="1"></circle>
          <circle cx="15" cy="19" r="1"></circle>
        </svg>
      </div>
      <div class="rule-info">
        <h3>${escapeHtml(rule.name)}</h3>
      </div>
      <div class="rule-actions">
        <label class="switch rule-switch" title="${rule.enabled ? t('dashboard_rules_disableRule') : t('dashboard_rules_enableRule')}">
          <input type="checkbox" class="rule-toggle" data-action="toggle" data-rule-id="${escapeHtml(rule.id)}" ${rule.enabled ? 'checked' : ''}>
          <span class="slider"></span>
        </label>
        <button class="btn-icon" data-action="test" title="${t('dashboard_rules_testRuleTitle')}">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7z"></path>
            <circle cx="12" cy="12" r="3"></circle>
          </svg>
        </button>
        <button class="btn-icon" data-action="run" title="${t('dashboard_rules_runRuleTitle')}">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <polygon points="5 3 19 12 5 21 5 3"></polygon>
          </svg>
        </button>
        <button class="btn-icon" data-action="edit" title="${t('common_edit')}">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
          </svg>
        </button>
        <button class="btn-icon" data-action="delete" title="${t('common_delete')}">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <polyline points="3 6 5 6 21 6"></polyline>
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
          </svg>
        </button>
      </div>
    </div>
    ${rule.switchedOffByUpdate && !rule.enabled ? `<p class="rule-note">${t('dashboard_rules_switchedOffByUpdate')}</p>` : ''}
    <div class="rule-details">
      <div class="rule-condition">
        <strong>${t('dashboard_rules_cardWhen')}</strong> ${escapeHtml(getConditionDescription(rule.when || rule.conditions))}
      </div>
      <div class="rule-action">
        <strong>${t('dashboard_rules_cardThen')}</strong> ${escapeHtml(getActionDescription(rule.then || rule.actions))}
      </div>
      ${triggerInfoHTML}
    </div>
  `;

  return card;
}

/**
 * Get trigger information HTML for a rule
 * Shows interval and next run time for repeat triggers
 */
async function getTriggerInfoHTML(rule) {
  const trigger = getTrigger(rule);

  if (trigger.type === 'repeat') {
    // Get next run time from chrome.alarms if rule is enabled
    const nextRunTime = rule.enabled ? await getNextRunTime(rule.id) : null;
    const nextRunHTML = nextRunTime
      ? ` <span style="color: #666;">${t('dashboard_rules_nextRun', nextRunTime)}</span>`
      : '';

    return `
      <div class="rule-trigger">
        <strong>${t('dashboard_rules_cardRuns')}</strong> ${escapeHtml(t('dashboard_rules_runsEvery', formatInterval(trigger.every)))}${nextRunHTML}
      </div>
    `;
  }

  if (trigger.type === 'once') {
    return `
      <div class="rule-trigger">
        <strong>${t('dashboard_rules_cardRuns')}</strong> ${t('dashboard_rules_runsOnceAt', new Date(trigger.at).toLocaleString())}
      </div>
    `;
  }

  if (trigger.type === 'immediate') {
    return `
      <div class="rule-trigger">
        <strong>${t('dashboard_rules_cardRuns')}</strong> ${t('dashboard_rules_runsImmediate')}
      </div>
    `;
  }

  return '';
}

/** Describe a duration such as '30m' in words: "30 minutes" */
function formatInterval(interval) {
  const { value, unit } = splitDuration(interval);
  const unitKeys = {
    m: 'dashboard_rules_interval_minutes',
    h: 'dashboard_rules_interval_hours',
    d: 'dashboard_rules_interval_days'
  };
  return tPlural(unitKeys[unit], value);
}

/**
 * Get next run time for a repeat rule from chrome.alarms
 * Returns formatted relative time string (e.g., "in 5 minutes")
 */
async function getNextRunTime(ruleId) {
  try {
    const alarmName = `rule-repeat:${ruleId}`;
    const alarm = await chrome.alarms.get(alarmName);

    if (!alarm || !alarm.scheduledTime) {
      return null;
    }

    const now = Date.now();
    const scheduledTime = alarm.scheduledTime;
    const diffMs = scheduledTime - now;

    // If past due (shouldn't happen, but handle it)
    if (diffMs < 0) {
      return t('dashboard_rules_nextOverdue');
    }

    // Format relative time
    const seconds = Math.floor(diffMs / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);

    if (days > 0) {
      return tPlural('dashboard_rules_nextIn_days', days);
    } else if (hours > 0) {
      return tPlural('dashboard_rules_nextIn_hours', hours);
    } else if (minutes > 0) {
      return tPlural('dashboard_rules_nextIn_minutes', minutes);
    } else {
      return tPlural('dashboard_rules_nextIn_seconds', seconds);
    }
  } catch (error) {
    console.error('Error getting next run time:', error);
    return null;
  }
}

function updateSampleRulesDropdown() {
  const sampleRuleItems = document.getElementById('sampleRuleItems');
  if (!sampleRuleItems) return;

  sampleRuleItems.innerHTML = '';

  // Filter out already installed samples
  const installedSampleIds = state.get('currentRules').map(r => r.originalSampleId).filter(Boolean);
  const availableSamples = state.get('sampleRules').filter(s => !installedSampleIds.includes(s.id));

  if (availableSamples.length === 0) {
    sampleRuleItems.innerHTML = `<div class="dropdown-item-text">${t('dashboard_rules_allTemplatesInstalled')}</div>`;
  } else {
    availableSamples.forEach(sample => {
      const item = document.createElement('button');
      item.className = 'dropdown-item sample-rule-item';
      item.dataset.sampleId = sample.id;
      item.innerHTML = `
        <div class="dropdown-item-content">
          <strong>${escapeHtml(sample.name)}</strong>
          <small>${escapeHtml(sample.description)}</small>
        </div>
      `;
      sampleRuleItems.appendChild(item);
    });
  }
}

// Localized label of a condition subject
function getSubjectLabel(subject) {
  const subjectLabels = {
    url: t('dashboard_rules_subject_url'),
    title: t('dashboard_rules_subject_title'),
    domain: t('dashboard_rules_subject_domain'),
    domainCount: t('dashboard_rules_subject_domainCount'),
    origin: t('dashboard_rules_subject_origin'),
    age: t('dashboard_rules_subject_age'),
    last_access: t('dashboard_rules_subject_lastAccess'),
    pinned: t('dashboard_rules_subject_pinned'),
    audible: t('dashboard_rules_subject_audible'),
    muted: t('dashboard_rules_subject_muted'),
    group: t('dashboard_rules_subject_group'),
    group_name: t('dashboard_rules_subject_groupName'),
    window_id: t('dashboard_rules_subject_windowId'),
    duplicate: t('dashboard_rules_subject_duplicate'),
    category: t('dashboard_rules_subject_category'),
    index: t('dashboard_rules_subject_index'),
    active: t('dashboard_rules_subject_active')
  };
  return subjectLabels[subject] || subject;
}

// Explain why the conditions builder rejected the conditions
function getConditionProblemText({ problem, condition }) {
  switch (problem) {
  case 'empty':
    return t('dashboard_rules_condProblemEmpty');
  case 'value':
    return t('dashboard_rules_condProblemValue', getSubjectLabel(condition.subject));
  case 'regex':
    return t('dashboard_rules_condProblemRegex', String(condition.value));
  default:
    return t('dashboard_rules_condUnknown');
  }
}

// Helper to describe conditions in new format
export function getNewFormatConditionDescription(conditions) {
  const junction = conditions.all ? 'all' : conditions.any ? 'any' : 'none';
  const items = conditions[junction] || [];

  if (items.length === 0) return t('dashboard_rules_condNoConditions');

  // Build description
  const descriptions = items.map(item => {
    if (item.subject) {
      const operatorLabels = {
        // Equality
        eq: t('dashboard_rules_op_eq'),
        neq: t('dashboard_rules_op_neq'),
        equals: t('dashboard_rules_op_equals'),
        // Comparison
        gt: t('dashboard_rules_op_gt'),
        gte: t('dashboard_rules_op_gte'),
        lt: t('dashboard_rules_op_lt'),
        lte: t('dashboard_rules_op_lte'),
        greater_than: t('dashboard_rules_op_greaterThan'),
        less_than: t('dashboard_rules_op_lessThan'),
        // String operations
        contains: t('dashboard_rules_op_contains'),
        notContains: t('dashboard_rules_op_notContains'),
        startsWith: t('dashboard_rules_op_startsWith'),
        endsWith: t('dashboard_rules_op_endsWith'),
        regex: t('dashboard_rules_op_regex'),
        // Array operations
        in: t('dashboard_rules_op_in'),
        nin: t('dashboard_rules_op_nin'),
        // Boolean
        is: t('dashboard_rules_op_is')
      };

      const subject = getSubjectLabel(item.subject);
      const operator = operatorLabels[item.operator] || item.operator;

      // Format value based on type
      let value = item.value;
      if (value === true) {
        value = t('dashboard_rules_valueYes');
      } else if (value === false) {
        value = t('dashboard_rules_valueNo');
      } else if (typeof value === 'number' && (item.subject === 'age' || item.subject === 'last_access')) {
        const duration = splitDuration(value);
        if (duration) value = `${duration.value}${duration.unit}`;
      }

      const description = t('dashboard_rules_condTriple', [String(subject), String(operator), String(value)]);
      return item.not ? t('dashboard_rules_condNot', description) : description;
    }
    return isGroup(item) ? `(${getNewFormatConditionDescription(item)})` : t('dashboard_rules_condUnknown');
  });

  const junctionLabels = {
    all: t('dashboard_rules_junctionAll'),
    any: t('dashboard_rules_junctionAny'),
    none: t('dashboard_rules_junctionNone')
  };
  return t('dashboard_rules_condJunctionOf', [junctionLabels[junction] || junction.toUpperCase(), descriptions.join(', ')]);
}

function getConditionDescription(conditions) {
  if (!conditions) return t('dashboard_rules_condNoConditions');

  if (!conditions.type) {
    const simplified = simplifyConditions(conditions);
    return getNewFormatConditionDescription(isGroup(simplified) ? simplified : { all: [simplified] });
  }

  // Handle old format for backward compatibility
  let description = '';
  switch (conditions.type) {
  case 'duplicate':
    description = t('dashboard_rules_condDuplicate');
    break;
  case 'domain_count':
    description = t('dashboard_rules_condDomainCount', String(conditions.minCount));
    break;
  case 'inactive':
    description = conditions.urlPatterns && conditions.urlPatterns.length > 0
      ? t('dashboard_rules_condTabsFrom', conditions.urlPatterns.join(', '))
      : t('dashboard_rules_condAllTabs');
    break;
  case 'age_and_domain':
    description = t('dashboard_rules_condTabsFrom', conditions.domains.join(', '));
    break;
  case 'url_pattern':
    description = t('dashboard_rules_condUrlsMatching', conditions.pattern);
    break;
  case 'category':
    const categoryNames = conditions.categories ? conditions.categories.join(', ') : t('dashboard_rules_condNoneCategories');
    description = t('dashboard_rules_condSitesInCategories', categoryNames);
    break;
  default:
    return t('dashboard_rules_condUnknown');
  }

  // Add time criteria if present
  const timeParts = [];
  if (conditions.timeCriteria) {
    if (conditions.timeCriteria.inactive !== undefined) {
      timeParts.push(t('dashboard_rules_condInactiveFor', String(conditions.timeCriteria.inactive)));
    }
    if (conditions.timeCriteria.age !== undefined) {
      timeParts.push(t('dashboard_rules_condOlderThan', String(conditions.timeCriteria.age)));
    }
    if (conditions.timeCriteria.notAccessed !== undefined) {
      timeParts.push(t('dashboard_rules_condNotAccessedFor', String(conditions.timeCriteria.notAccessed)));
    }
  }

  // Handle legacy format for backward compatibility
  if (conditions.inactiveMinutes && !conditions.timeCriteria) {
    timeParts.push(t('dashboard_rules_condInactiveFor', String(conditions.inactiveMinutes)));
  }
  if (conditions.ageMinutes && !conditions.timeCriteria) {
    timeParts.push(t('dashboard_rules_condOlderThan', String(conditions.ageMinutes)));
  }
  
  if (timeParts.length > 0) {
    description += ` (${timeParts.join(', ')})`;
  }
  
  return description;
}

function getActionLabel(type) {
  const labels = {
    close: t('dashboard_rules_action_close'),
    'close-duplicates': t('dashboard_rules_action_closeDuplicates'),
    group: t('dashboard_rules_action_group'),
    snooze: t('dashboard_rules_action_snooze'),
    move_to_window: t('dashboard_rules_action_moveToWindow'),
    pin: t('dashboard_rules_action_pin'),
    unpin: t('dashboard_rules_action_unpin'),
    mute: t('dashboard_rules_action_mute'),
    unmute: t('dashboard_rules_action_unmute'),
    suspend: t('dashboard_rules_action_suspend'),
    discard: t('dashboard_rules_action_suspend')
  };
  return labels[type] || type;
}

function getActionDescription(actions) {
  // Handle new format (array of actions)
  if (Array.isArray(actions)) {
    if (actions.length === 0) return t('dashboard_rules_actionNoActions');

    const actionDescriptions = actions.map(normalizeAction).map(action => {
      let desc = getActionLabel(action.type);

      // Add parameters
      if (action.keep) desc += ` ${t('dashboard_rules_actionKeep', String(action.keep))}`;
      if (action.scope && action.scope !== 'global') desc += ` ${t('dashboard_rules_actionScope', String(action.scope))}`;
      if (action.group_by) desc += ` ${t('dashboard_rules_actionBy', String(action.group_by))}`;
      if (action.type === 'snooze') desc += ` ${t('dashboard_rules_actionFor', String(getSnoozeDuration(action)))}`;

      return desc;
    });

    return actionDescriptions.join(', ');
  }

  // Handle old format
  switch (actions.type) {
  case 'close':
    return t('dashboard_rules_action_close');
  case 'group':
    return t('dashboard_rules_actionGroupByOld', String(actions.groupBy));
  case 'snooze':
    return t('dashboard_rules_actionSnoozeMinutesOld', String(actions.snoozeMinutes));
  case 'suspend':
    return t('dashboard_rules_actionSuspendOld', actions.excludePinned ? t('dashboard_rules_actionSuspendExcludePinned') : '');
  default:
    return t('dashboard_rules_actionUnknown');
  }
}

export function setupRulesEventListeners() {
  // Dropdown toggle
  const dropdownBtn = document.getElementById('addRuleDropdown');
  const dropdownMenu = document.getElementById('addRuleMenu');

  if (dropdownBtn && !dropdownBtn.hasListener) {
    dropdownBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      dropdownMenu.classList.toggle('show');
    });
    dropdownBtn.hasListener = true;

    // Close dropdown when clicking outside
    document.addEventListener('click', () => {
      dropdownMenu.classList.remove('show');
    });

    dropdownMenu.addEventListener('click', (e) => {
      e.stopPropagation();
    });
  }
  
  // Purge All Rules button
  const purgeBtn = document.getElementById('purgeAllRulesBtn');
  if (purgeBtn && !purgeBtn.hasListener) {
    purgeBtn.addEventListener('click', purgeAllRules);
    purgeBtn.hasListener = true;
  }

  // Add custom rule button
  const addCustomBtn = document.getElementById('addCustomRuleBtn');
  if (addCustomBtn && !addCustomBtn.hasListener) {
    addCustomBtn.addEventListener('click', () => {
      openRuleModal();
      dropdownMenu.classList.remove('show');
    });
    addCustomBtn.hasListener = true;
  }

  // Test all rules button
  const testAllBtn = document.getElementById('testAllRulesBtn');
  if (testAllBtn && !testAllBtn.hasListener) {
    testAllBtn.addEventListener('click', () => testAllRules());
    testAllBtn.hasListener = true;
  }

  // Create first rule button (in empty state) - triggers dropdown
  const createFirstBtn = document.getElementById('createFirstRuleBtn');
  if (createFirstBtn && !createFirstBtn.hasListener) {
    createFirstBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      // Position dropdown near the button for better UX in empty state
      const dropdownMenu = document.getElementById('addRuleMenu');
      const btnRect = createFirstBtn.getBoundingClientRect();
      dropdownMenu.style.position = 'fixed';
      dropdownMenu.style.top = `${btnRect.bottom + 8}px`;
      dropdownMenu.style.left = `${btnRect.left}px`;
      dropdownMenu.style.right = 'auto';
      dropdownMenu.classList.toggle('show');

      // Reset position when closed
      const resetPosition = () => {
        if (!dropdownMenu.classList.contains('show')) {
          dropdownMenu.style.position = '';
          dropdownMenu.style.top = '';
          dropdownMenu.style.left = '';
          dropdownMenu.style.right = '';
          document.removeEventListener('click', resetPosition);
        }
      };

      setTimeout(() => {
        document.addEventListener('click', resetPosition);
      }, 0);
    });
    createFirstBtn.hasListener = true;
  }

  // Modal buttons
  const closeModalBtn = document.getElementById('closeRuleModal');
  const cancelBtn = document.getElementById('cancelRuleBtn');
  const saveBtn = document.getElementById('saveRuleBtn');

  if (closeModalBtn && !closeModalBtn.hasListener) {
    closeModalBtn.addEventListener('click', closeRuleModal);
    closeModalBtn.hasListener = true;
  }

  if (cancelBtn && !cancelBtn.hasListener) {
    cancelBtn.addEventListener('click', closeRuleModal);
    cancelBtn.hasListener = true;
  }

  if (saveBtn && !saveBtn.hasListener) {
    saveBtn.addEventListener('click', saveRule);
    saveBtn.hasListener = true;
  }

  // Add Action button
  const addActionBtn = document.getElementById('addActionBtn');
  if (addActionBtn && !addActionBtn.hasListener) {
    addActionBtn.addEventListener('click', () => {
      openActionModal();
    });
    addActionBtn.hasListener = true;
  }

  // Actions container click handler
  const actionsContainer = document.getElementById('actionsContainer');
  if (actionsContainer && !actionsContainer.hasListener) {
    actionsContainer.addEventListener('click', (e) => {
      if (e.target.classList.contains('remove-action')) {
        const index = parseInt(e.target.closest('.action-item').dataset.index);
        currentActions.splice(index, 1);
        updateActionsUI();
      }
    });
    actionsContainer.hasListener = true;
  }

  // Trigger type select
  const triggerSelect = document.getElementById('triggerType');
  if (triggerSelect && !triggerSelect.hasListener) {
    triggerSelect.addEventListener('change', updateTriggerParams);
    triggerSelect.hasListener = true;
  }

  // Rule card actions (use event delegation)
  const rulesList = document.getElementById('rulesList');
  if (rulesList && !rulesList.hasListener) {
    rulesList.addEventListener('click', handleRuleAction);
    rulesList.hasListener = true;
  }

  // Sample rule installations from dropdown
  const sampleRuleItems = document.getElementById('sampleRuleItems');
  if (sampleRuleItems && !sampleRuleItems.hasListener) {
    sampleRuleItems.addEventListener('click', async (e) => {
      const sampleItem = e.target.closest('.sample-rule-item');
      if (!sampleItem) return;

      const sampleId = sampleItem.dataset.sampleId;
      const sample = state.get('sampleRules').find(s => s.id === sampleId);

      if (sample) {
        await installSampleRule(sample);
        dropdownMenu.classList.remove('show');
      }
    });
    sampleRuleItems.hasListener = true;
  }

  // Quick actions
  const disableAllBtn = document.getElementById('disableAllRules');
  const enableAllBtn = document.getElementById('enableAllRules');

  if (disableAllBtn && !disableAllBtn.hasListener) {
    disableAllBtn.addEventListener('click', () => toggleAllRules(false));
    disableAllBtn.hasListener = true;
  }

  if (enableAllBtn && !enableAllBtn.hasListener) {
    enableAllBtn.addEventListener('click', () => toggleAllRules(true));
    enableAllBtn.hasListener = true;
  }

  // Event delegation for action parameter changes (CSP-compliant)
  const modal = document.getElementById('ruleModal');
  if (modal && !modal.hasActionParamListener) {
    modal.addEventListener('change', (e) => {
      const target = e.target;

      // Handle select dropdowns
      if (target.classList.contains('action-param-select')) {
        const index = parseInt(target.dataset.actionIndex);
        const param = target.dataset.param;
        updateActionParam(index, param, target.value);
      }

      // Handle checkboxes
      else if (target.classList.contains('action-param-checkbox')) {
        const index = parseInt(target.dataset.actionIndex);
        const param = target.dataset.param;
        updateActionParam(index, param, target.checked);
      }

      // Handle text inputs
      else if (target.classList.contains('action-param-input')) {
        const index = parseInt(target.dataset.actionIndex);
        const param = target.dataset.param;
        updateActionParam(index, param, target.value);
      }

      // Handle snooze duration value
      else if (target.classList.contains('action-param-snooze-value')) {
        const action = currentActions[parseInt(target.dataset.actionIndex)];
        const value = Math.floor(Number(target.value));
        if (value >= 1) updateSnoozeDuration(action, { value });
        target.value = getSnoozeFields(action).value; // The last valid number
      }

      // Handle snooze duration unit
      else if (target.classList.contains('action-param-snooze-unit')) {
        updateSnoozeDuration(currentActions[parseInt(target.dataset.actionIndex)], { unit: target.value });
      }
    });
    modal.hasActionParamListener = true;
  }

  // Setup drag and drop for rules
  setupRuleDragAndDrop();
}

export async function handleRuleAction(e) {
  // Handle switch toggle separately
  if (e.target.classList.contains('rule-toggle')) {
    const ruleId = e.target.dataset.ruleId;
    await toggleRule(ruleId, e.target.checked);
    return;
  }

  const btn = e.target.closest('button[data-action]');
  if (!btn) return;

  const action = btn.dataset.action;
  const ruleCard = btn.closest('.rule-card');
  const ruleId = ruleCard?.dataset.ruleId;

  switch (action) {
  case 'test':
    await testRule(ruleId);
    break;
  case 'run':
    await runRule(ruleId);
    break;
  case 'edit':
    const rule = state.get('currentRules').find(r => r.id === ruleId);
    openRuleModal(rule);
    break;
  case 'delete':
    if (confirm(t('dashboard_rules_confirmDelete'))) {
      await deleteRule(ruleId);
    }
    break;
  }
}

export async function installSampleRule({ id: originalSampleId, ...sample }) {
  const rule = {
    ...sample,
    originalSampleId,
    enabled: true, // Enable by default when installing
    createdAt: Date.now()
  };
  await changeRules({ action: 'addRule', rule }, t('dashboard_rules_templateInstalled'));
}

// Store the conditions builder instance
let conditionsBuilder = null;
let currentActions = [];
let shownFields = null; // What the fields said when the editor was opened

export function openRuleModal(rule = null) {
  const modal = document.getElementById('ruleModal');
  const modalTitle = document.getElementById('ruleModalTitle');

  // Edit a copy, so that nothing changes if the user cancels
  rule = structuredClone(rule);

  // Update modal title
  modalTitle.textContent = rule ? t('dashboard_rules_modalTitleEdit') : t('dashboard_rules_modalTitleCreate');

  // Store editing state
  state.set('editingRuleId', rule?.id || null);

  // Reset form elements
  document.getElementById('ruleName').value = rule?.name || '';
  document.getElementById('ruleEnabled').checked = rule ? rule.enabled : true;
  
  // Initialize conditions builder
  const conditionsContainer = document.getElementById('conditionsContainer');
  
  // Convert old format to new format if needed
  let conditions = { all: [] };
  if (rule?.when) {
    conditions = rule.when;
  } else if (rule?.conditions) {
    // Convert old conditions format to new format
    conditions = convertOldConditionsToNew(rule.conditions);
  }
  
  // Create new conditions builder instance
  if (conditionsBuilder) {
    conditionsBuilder = null;
  }
  
  conditionsBuilder = new ConditionsBuilder(conditionsContainer, conditions, {
    previewSelector: '#conditionPreview'
  });
  
  // Initialize actions
  currentActions = [];
  if (rule?.then) {
    currentActions = [rule.then].flat().map(normalizeAction);
  } else if (rule?.actions) {
    // Convert old actions format to new format
    currentActions = [convertOldActionToNew(rule.actions)];
  }
  updateActionsUI();
  
  // Initialize trigger
  const trigger = rule ? getTrigger(rule) : { type: 'immediate' };
  document.getElementById('triggerType').value = trigger.type;
  updateTriggerParams();

  if (rule && trigger.type === 'immediate') {
    document.getElementById('debounce').checked = rule.trigger.debounce ?? true;
    if (rule.trigger.debounceDuration) {
      document.getElementById('debounceDuration').value = rule.trigger.debounceDuration;
    }
  } else if (trigger.type === 'repeat') {
    const { value, unit } = splitDuration(trigger.every);
    document.getElementById('repeatInterval').value = value;
    document.getElementById('repeatUnit').value = unit;
  } else if (trigger.type === 'once') {
    document.getElementById('onceAt').value = toDateTimeInput(new Date(trigger.at));
  }
  shownFields = readRuleFields();

  openDialog(modal, closeRuleModal);
}

// Convert old conditions format to new Rules Engine 2.0 format
function convertOldConditionsToNew(oldConditions) {
  if (!oldConditions) return { all: [] };
  
  const conditions = [];
  
  switch (oldConditions.type) {
  case 'duplicate':
    conditions.push({ subject: 'duplicate', operator: 'eq', value: true });
    break;

  case 'domain_count':
    if (oldConditions.minCount) {
      conditions.push({ subject: 'domainCount', operator: 'gte', value: oldConditions.minCount });
    }
    break;
      
  case 'inactive':
    if (oldConditions.urlPatterns) {
      conditions.push({
        any: oldConditions.urlPatterns.map(pattern => ({
          subject: 'domain', operator: 'contains', value: pattern
        }))
      });
    }
    if (oldConditions.timeCriteria?.inactive) {
      conditions.push({
        subject: 'last_access',
        operator: 'gt',
        value: `${oldConditions.timeCriteria.inactive}m`
      });
    }
    break;
      
  case 'url_pattern':
    if (oldConditions.pattern) {
      conditions.push({ subject: 'url', operator: 'regex', value: oldConditions.pattern });
    }
    break;
      
  case 'age_and_domain':
    if (oldConditions.domains) {
      conditions.push({
        any: oldConditions.domains.map(domain => ({
          subject: 'domain', operator: 'eq', value: domain
        }))
      });
    }
    break;
      
  case 'category':
    if (oldConditions.categories) {
      conditions.push({ subject: 'category', operator: 'in', value: oldConditions.categories });
    }
    break;
  }
  
  // Add time criteria
  if (oldConditions.timeCriteria) {
    if (oldConditions.timeCriteria.age) {
      conditions.push({
        subject: 'age',
        operator: 'gt',
        value: `${oldConditions.timeCriteria.age}m`
      });
    }
    if (oldConditions.timeCriteria.notAccessed) {
      conditions.push({
        subject: 'last_access',
        operator: 'gt',
        value: `${oldConditions.timeCriteria.notAccessed}m`
      });
    }
  }
  
  return conditions.length > 0 ? { all: conditions } : { all: [] };
}

// Convert old action format to new format
function convertOldActionToNew(oldAction) {
  if (!oldAction) return { type: 'close' };
  
  const action = { type: oldAction.type };
  
  switch (oldAction.type) {
  case 'close':
    break;
  case 'group':
    action.group_by = oldAction.groupBy || 'domain';
    break;
  case 'snooze':
    action.for = `${oldAction.snoozeMinutes || 60}m`;
    break;
  case 'suspend':
    if (oldAction.excludePinned) action.exclude_pinned = true;
    break;
  }
  
  return action;
}

// Update actions UI
function updateActionsUI() {
  const container = document.getElementById('actionsContainer');
  container.innerHTML = '';
  
  // Check for validation issues
  const validation = validateActionList(currentActions);
  
  // Update container class based on whether we have actions
  if (currentActions.length > 0) {
    container.classList.add('has-actions');
  } else {
    container.classList.remove('has-actions');
  }
  
  currentActions.forEach((action, index) => {
    const actionEl = createActionElement(action, index);
    container.appendChild(actionEl);
  });
  
  if (currentActions.length === 0) {
    container.innerHTML = `<p class="text-muted">${t('dashboard_rules_noActionsDefined')}</p>`;
  } else if (!validation.valid) {
    // Add warning about incompatible actions
    const warning = document.createElement('div');
    warning.className = 'compatibility-warning';
    warning.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M12 2L2 22h20L12 2z M12 8v6 M12 18h.01"/>
      </svg>
      <span>${escapeHtml(validation.errors[0])}</span>
    `;
    container.appendChild(warning);
  }
  
  // Update Add Action button state
  const addActionBtn = document.getElementById('addActionBtn');
  if (addActionBtn) {
    const compatibleActions = getCompatibleActions(currentActions);
    addActionBtn.disabled = compatibleActions.length === 0;
    if (compatibleActions.length === 0) {
      addActionBtn.title = currentActions.some(a => a.type === 'close')
        ? t('dashboard_rules_closeNotCombinable')
        : t('dashboard_rules_noMoreCompatible');
    } else {
      addActionBtn.title = '';
    }
  }
}

// Create action element
function createActionElement(action, index) {
  const div = document.createElement('div');
  div.className = 'action-item';
  div.dataset.index = index;
  
  div.innerHTML = `
    <div class="action-header">
      <span class="action-number">${escapeHtml(index + 1)}.</span>
      <span class="action-type">${escapeHtml(getActionLabel(action.type))}</span>
      <button class="btn-icon remove-action" title="${t('dashboard_rules_removeAction')}">×</button>
    </div>
    <div class="action-params">
      ${getActionParamsHTML(action)}
    </div>
  `;
  
  return div;
}

// Get action parameters HTML
function getActionParamsHTML(action) {
  switch (action.type) {
  case 'close':
    return ''; // No parameters needed for close action

  case 'close-duplicates':
    return `
        <label>${t('dashboard_rules_paramKeep')}
          <select data-action-index="${currentActions.indexOf(action)}" data-param="keep" class="action-param-select">
            <option value="oldest" ${!action.keep || action.keep === 'oldest' ? 'selected' : ''}>${t('dashboard_rules_paramKeepOldest')}</option>
            <option value="newest" ${action.keep === 'newest' ? 'selected' : ''}>${t('dashboard_rules_paramKeepNewest')}</option>
            <option value="none" ${action.keep === 'none' ? 'selected' : ''}>${t('dashboard_rules_paramKeepNone')}</option>
          </select>
        </label>
        <label>${t('dashboard_rules_paramScope')}
          <select data-action-index="${currentActions.indexOf(action)}" data-param="scope" class="action-param-select">
            <option value="global" ${!action.scope || action.scope === 'global' ? 'selected' : ''}>${t('dashboard_rules_paramScopeGlobal')}</option>
            <option value="per-window" ${action.scope === 'per-window' ? 'selected' : ''}>${t('dashboard_rules_paramScopePerWindow')}</option>
          </select>
        </label>
      `;

  case 'group':
    return `
        <label>${t('dashboard_rules_paramGroupBy')}
          <select data-action-index="${currentActions.indexOf(action)}" data-param="group_by" class="action-param-select">
            <option value="domain" ${action.group_by === 'domain' ? 'selected' : ''}>${t('dashboard_rules_paramGroupByDomain')}</option>
            <option value="category" ${action.group_by === 'category' ? 'selected' : ''}>${t('dashboard_rules_paramGroupByCategory')}</option>
            <option value="window" ${action.group_by === 'window' ? 'selected' : ''}>${t('dashboard_rules_paramGroupByWindow')}</option>
          </select>
        </label>
        <label>${t('dashboard_rules_paramName')}
          <input type="text" value="${escapeHtml(action.name || '')}" placeholder="${t('dashboard_rules_paramNamePlaceholder')}"
            data-action-index="${currentActions.indexOf(action)}" data-param="name" class="action-param-input">
        </label>
      `;

  case 'snooze':
    const duration = getSnoozeFields(action);
    return `
        <label>${t('dashboard_rules_paramSnoozeFor')}
          <input type="number" value="${escapeHtml(duration.value)}" min="1"
            data-action-index="${currentActions.indexOf(action)}" data-param="snooze-value" class="action-param-snooze-value">
          <select data-action-index="${currentActions.indexOf(action)}" data-param="snooze-unit" class="action-param-snooze-unit">
            <option value="m" ${duration.unit === 'm' ? 'selected' : ''}>${t('dashboard_rules_paramUnitMinutes')}</option>
            <option value="h" ${duration.unit === 'h' ? 'selected' : ''}>${t('dashboard_rules_paramUnitHours')}</option>
            <option value="d" ${duration.unit === 'd' ? 'selected' : ''}>${t('dashboard_rules_paramUnitDays')}</option>
          </select>
        </label>
      `;

  case 'move_to_window':
    return `
        <label>${t('dashboard_rules_paramTargetWindow')}
          <select data-action-index="${currentActions.indexOf(action)}" data-param="window_id" class="action-param-select">
            <option value="new">${t('dashboard_rules_paramTargetNew')}</option>
            <option value="current" ${action.window_id === 'current' ? 'selected' : ''}>${t('dashboard_rules_paramTargetCurrent')}</option>
          </select>
        </label>
      `;
      
  default:
    return '';
  }
}

/** The duration of a snooze action as a number and a unit */
function getSnoozeFields(action) {
  return splitDuration(getSnoozeDuration(action)) || { value: 1, unit: 'h' };
}

// Update action parameter
function updateActionParam(index, param, value) {
  if (currentActions[index]) {
    currentActions[index][param] = value;
  }
}

// Update the value or the unit of a snooze duration
function updateSnoozeDuration(action, change) {
  const { value, unit } = { ...getSnoozeFields(action), ...change };
  action.for = `${value}${unit}`;
  delete action.until; // Where older versions saved it
}

/** Value for a datetime-local input (YYYY-MM-DDTHH:mm), which works in the user's time zone */
function toDateTimeInput(date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

// Update trigger parameters
function updateTriggerParams() {
  const triggerType = document.getElementById('triggerType').value;
  const paramsContainer = document.getElementById('triggerParams');
  
  paramsContainer.innerHTML = '';
  
  switch (triggerType) {
  case 'repeat':
    paramsContainer.innerHTML = `
        <label>${t('dashboard_rules_triggerRepeatEvery')}
          <input type="number" id="repeatInterval" min="1" value="30">
          <select id="repeatUnit">
            <option value="m">${t('dashboard_rules_paramUnitMinutes')}</option>
            <option value="h">${t('dashboard_rules_paramUnitHours')}</option>
            <option value="d">${t('dashboard_rules_paramUnitDays')}</option>
          </select>
        </label>
      `;
    break;

  case 'once':
    const dateStr = toDateTimeInput(new Date());
    paramsContainer.innerHTML = `
        <label>${t('dashboard_rules_triggerRunAt')}
          <input type="datetime-local" id="onceAt" value="${dateStr}" min="${dateStr}">
        </label>
      `;
    break;

  case 'immediate':
    paramsContainer.innerHTML = `
        <label class="checkbox-with-help">
          <input type="checkbox" id="debounce" checked>
          <span>${t('dashboard_rules_triggerDebounce')}</span>
          <span class="help-tooltip" title="${t('dashboard_rules_triggerDebounceHelp')}">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="10"></circle>
              <path d="M9.5 9a3 3 0 0 1 5 0c0 2-3 3-3 3"></path>
              <circle cx="12" cy="17" r="1"></circle>
            </svg>
          </span>
        </label>
        <div style="margin-top: 8px; display: flex; align-items: center; gap: 8px;">
          <label for="debounceDuration" style="font-size: 13px;">${t('dashboard_rules_triggerWaitFor')}</label>
          <input type="number" id="debounceDuration" value="2" min="0.1" max="60" step="0.1" style="width: 60px; padding: 4px 8px; border: 1px solid #ddd; border-radius: 4px;">
          <span style="font-size: 13px; color: #666;">${t('dashboard_rules_triggerSeconds')}</span>
        </div>
      `;
    break;
  }
}

/** Ask which action to add to the rule. The button for it is disabled if none can be added */
function openActionModal() {
  const optionsHTML = getCompatibleActions(currentActions)
    .map(type => `<option value="${escapeHtml(type)}">${escapeHtml(getActionLabel(type))}</option>`)
    .join('');

  const modal = document.createElement('div');
  modal.className = 'modal action-modal';
  modal.innerHTML = `
    <div class="modal-content modal-sm">
      <div class="modal-header">
        <h3>${t('dashboard_rules_addAction')}</h3>
        <button class="close-btn">&times;</button>
      </div>
      <div class="modal-body">
        <label for="newActionType">${t('dashboard_rules_actionType')}</label>
        <select id="newActionType" class="form-select">
          ${optionsHTML}
        </select>
        ${currentActions.length > 0 ? `<p class="text-muted" style="margin-top: 10px; font-size: 13px;">${t('dashboard_rules_onlyCompatible')}</p>` : ''}
      </div>
      <div class="modal-footer">
        <button class="btn btn-secondary cancel-action">${t('common_cancel')}</button>
        <button class="btn btn-primary add-action-confirm">${t('dashboard_rules_addAction')}</button>
      </div>
    </div>
  `;

  const close = () => {
    closeDialog(modal);
    modal.remove();
  };
  modal.querySelector('.close-btn').addEventListener('click', close);
  modal.querySelector('.cancel-action').addEventListener('click', close);

  modal.querySelector('.add-action-confirm').addEventListener('click', () => {
    const defaults = {
      snooze: { for: '1h' },
      group: { group_by: 'domain' },
      'close-duplicates': { keep: 'oldest', scope: 'global' },
      move_to_window: { window_id: 'new' }
    };
    const type = modal.querySelector('#newActionType').value;
    currentActions.push({ type, ...defaults[type] });
    updateActionsUI();
    close();
  });

  document.body.appendChild(modal);
  openDialog(modal, close);
}

export function closeRuleModal() {
  closeDialog(document.getElementById('ruleModal'));
  state.set('editingRuleId', null);
  
  // Clean up conditions builder
  if (conditionsBuilder) {
    conditionsBuilder = null;
  }
  
  // Reset actions
  currentActions = [];
}


export async function saveRule() {
  const editingId = state.get('editingRuleId');
  
  // Get form values
  const name = document.getElementById('ruleName').value.trim();
  
  if (!name) {
    alert(t('dashboard_rules_enterName'));
    return;
  }

  // Validate conditions
  if (!conditionsBuilder) {
    alert(t('dashboard_rules_conditionsNotInit'));
    return;
  }

  const validation = conditionsBuilder.validate();
  if (!validation.valid) {
    alert(t('dashboard_rules_invalidConditions', getConditionProblemText(validation)));
    return;
  }

  // Validate actions
  if (currentActions.length === 0) {
    alert(t('dashboard_rules_addAtLeastOneAction'));
    return;
  }

  // Validate action compatibility
  const actionValidation = validateActionList(currentActions);
  if (!actionValidation.valid) {
    alert(t('dashboard_rules_invalidActions', actionValidation.errors.join(', ')));
    return;
  }
  
  const fields = readRuleFields();
  if (fields.trigger.problem) {
    alert(t(fields.trigger.problem));
    return;
  }

  const saveBtn = document.getElementById('saveRuleBtn');
  saveBtn.disabled = true; // A second click would add the rule twice
  const now = Date.now();
  // What was not touched stays exactly the same: the rule may have been switched off meanwhile, and a
  // new time that has passed would run right away
  const isSaved = editingId
    ? await changeRules({ action: 'updateRule', ruleId: editingId, updates: { ...getChangedFields(shownFields, fields), updatedAt: now } }, t('dashboard_rules_updated'))
    : await changeRules({ action: 'addRule', rule: { ...fields, createdAt: now, updatedAt: now } }, t('dashboard_rules_created'));
  saveBtn.disabled = false;

  if (isSaved) closeRuleModal();
}

/**
 * A copy of what the fields of the editor say now. A rule can have more than that, such as a
 * description or flags.
 */
function readRuleFields() {
  return structuredClone({
    name: document.getElementById('ruleName').value.trim(),
    enabled: document.getElementById('ruleEnabled').checked,
    when: conditionsBuilder.getConditions(),
    then: sortActionsByPriority(currentActions), // For optimal execution
    trigger: readTrigger()
  });
}

/** The trigger as the fields of the editor have it, or `{ problem }` with a message key */
function readTrigger() {
  const type = document.getElementById('triggerType').value;

  if (type === 'immediate') {
    return {
      type,
      debounce: document.getElementById('debounce').checked,
      debounceDuration: parseFloat(document.getElementById('debounceDuration').value || '2')
    };
  }
  if (type === 'repeat') {
    const interval = Number(document.getElementById('repeatInterval').value);
    if (!(interval > 0)) return { problem: 'dashboard_rules_enterInterval' };
    return { type, repeat_every: `${interval}${document.getElementById('repeatUnit').value}` };
  }
  if (type === 'once') {
    const time = document.getElementById('onceAt').value;
    if (!time) return { problem: 'dashboard_rules_enterTime' };
    return { type, once_at: new Date(time).toISOString() };
  }
  return { type: 'manual' };
}

export async function toggleRule(ruleId, enabled) {
  await changeRules({ action: 'patchRules', updates: [{ id: ruleId, enabled }] });
}

export async function deleteRule(ruleId) {
  await changeRules({ action: 'deleteRule', ruleId }, t('dashboard_rules_deleted'));
}

// Purge all rules
async function purgeAllRules() {
  if (!confirm(t('dashboard_rules_confirmPurge'))) return;
  await changeRules({ action: 'updateRules', rules: [] }, t('dashboard_rules_purged'));
}

export async function toggleAllRules(enabled) {
  const updates = state.get('currentRules').map(({ id }) => ({ id, enabled }));
  await changeRules({ action: 'patchRules', updates },
    enabled ? t('dashboard_rules_allEnabled') : t('dashboard_rules_allDisabled'));
}

export async function runRule(ruleId) {
  const rule = state.get('currentRules').find(r => r.id === ruleId);
  if (!rule) return;

  const btn = document.querySelector(`[data-rule-id="${ruleId}"] button[data-action="run"]`);
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<svg class="spinner" width="16" height="16" viewBox="0 0 50 50"><circle cx="25" cy="25" r="20" fill="none" stroke="currentColor" stroke-width="5"></circle></svg>';
  }

  try {
    const result = await sendMessage({
      action: 'executeRule',
      ruleId: ruleId
    });

    if (result.success) {
      // Format detailed action message
      const actionMessage = formatActionCounts(result.actionCounts);
      const notificationType = result.actionCount > 0 ? 'success' : 'info';

      showNotification(
        t('dashboard_rules_ruleExecuted', actionMessage),
        notificationType
      );
    } else {
      showNotification(t('dashboard_rules_ruleExecutionFailed', result.error), 'error');
    }
  } catch (error) {
    showNotification(t('dashboard_rules_ruleExecutionError', error.message), 'error');
  } finally {
    // Always restore button state
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>';
    }
  }
}

export async function testRule(ruleId) {
  const rule = state.get('currentRules').find(r => r.id === ruleId);
  if (!rule) return;
  
  const btn = document.querySelector(`[data-rule-id="${ruleId}"] button[data-action="test"]`);
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<svg class="spinner" width="16" height="16" viewBox="0 0 50 50"><circle cx="25" cy="25" r="20" fill="none" stroke="currentColor" stroke-width="5"></circle></svg>';
  }
  
  try {
    const result = await sendMessage({
      action: 'previewRule',
      ruleId: ruleId
    });
    
    if (result.success) {
      const count = result.affectedCount;
      const notificationType = count > 0 ? 'success' : 'info';
      const message = count > 0
        ? tPlural('dashboard_rules_previewAffected', count)
        : result.unchangedCount > 0
          ? tPlural('dashboard_rules_previewUnchanged', result.unchangedCount)
          : t('dashboard_rules_previewNoMatch');

      showNotification(message, notificationType);

      if (result.affectedTabs && result.affectedTabs.length > 0) {
        showTestResultsModal(result.affectedTabs, rule);
      }
    } else if (result.error) {
      showNotification(t('dashboard_rules_testFailed', result.error), 'error');
    } else {
      // Unexpected format
      console.error('Unexpected preview result format:', result);
      showNotification(t('dashboard_rules_unableToPreview'), 'error');
    }
  } catch (error) {
    showNotification(t('dashboard_rules_testError', error.message), 'error');
  }

  // Restore button to preview/eye icon
  if (btn) {
    btn.disabled = false;
    btn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7z"></path><circle cx="12" cy="12" r="3"></circle></svg>';
  }
}

export async function testAllRules() {
  const enabledRules = state.get('currentRules').filter(r => r.enabled);
  if (enabledRules.length === 0) {
    showNotification(t('dashboard_rules_noEnabledToTest'), 'info');
    return;
  }

  const btn = document.getElementById('testAllRulesBtn');
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<svg class="spinner" width="16" height="16" viewBox="0 0 50 50"><circle cx="25" cy="25" r="20" fill="none" stroke="currentColor" stroke-width="5"></circle></svg> ${t('dashboard_rules_testing')}`;
  }
  
  let totalAffected = 0;
  let failure = null;

  for (const rule of enabledRules) {
    try {
      const result = await sendMessage({
        action: 'previewRule',
        ruleId: rule.id
      });
      
      totalAffected += result.affectedCount;
    } catch (error) {
      console.error(`Error testing rule ${rule.name}:`, error);
      failure ??= error;
    }
  }
  
  // Show results
  if (failure) {
    showNotification(t('dashboard_rules_testError', failure.message), 'error');
  } else if (totalAffected > 0) {
    showNotification(tPlural('dashboard_rules_testCompleteAffected', totalAffected), 'info');
  } else {
    showNotification(t('dashboard_rules_testNoneAffected'), 'info');
  }
  
  // Restore button
  if (btn) {
    btn.disabled = false;
    btn.innerHTML = t('dashboard_rules_testAll');
  }
}

export function setupRuleDragAndDrop() {
  let draggedElement = null;
  let placeholder = null;

  const rulesList = document.getElementById('rulesList');
  if (!rulesList || rulesList.hasDragHandler) return;

  rulesList.hasDragHandler = true;

  // Create placeholder element
  placeholder = document.createElement('div');
  placeholder.className = 'rule-card-placeholder';

  // Enable dragging only when mousedown on handle
  rulesList.addEventListener('mousedown', (e) => {
    const handle = e.target.closest('.rule-drag-handle');
    if (handle) {
      const card = handle.closest('.rule-card');
      if (card) {
        card.draggable = true;
      }
    }
  });

  // Disable dragging on mouseup
  rulesList.addEventListener('mouseup', () => {
    const cards = rulesList.querySelectorAll('.rule-card');
    cards.forEach(card => {
      card.draggable = false;
    });
  });
  
  rulesList.addEventListener('dragstart', (e) => {
    const ruleCard = e.target.closest('.rule-card');
    if (!ruleCard) return;

    draggedElement = ruleCard;
    ruleCard.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', ''); // Firefox requires this
  });
  
  rulesList.addEventListener('dragend', () => {
    if (draggedElement) {
      draggedElement.classList.remove('dragging');
      draggedElement = null;
    }
    if (placeholder.parentNode) {
      placeholder.parentNode.removeChild(placeholder);
    }
  });
  
  rulesList.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (!draggedElement) return;
    
    const afterElement = getDragAfterElement(rulesList, e.clientY);
    
    if (afterElement == null) {
      rulesList.appendChild(placeholder);
    } else {
      rulesList.insertBefore(placeholder, afterElement);
    }
  });
  
  rulesList.addEventListener('drop', async (e) => {
    e.preventDefault();
    if (!draggedElement) return;
    
    // Insert dragged element where placeholder is
    if (placeholder.parentNode) {
      placeholder.parentNode.insertBefore(draggedElement, placeholder);
      placeholder.parentNode.removeChild(placeholder);
    }
    
    // Update priorities based on new order
    await updateRulePriorities();
  });
  
  function getDragAfterElement(container, y) {
    const draggableElements = [...container.querySelectorAll('.rule-card:not(.dragging)')];
    
    return draggableElements.reduce((closest, child) => {
      const box = child.getBoundingClientRect();
      const offset = y - box.top - box.height / 2;
      
      if (offset < 0 && offset > closest.offset) {
        return { offset: offset, element: child };
      } else {
        return closest;
      }
    }, { offset: Number.NEGATIVE_INFINITY }).element;
  }
}

/** Save the order in which the rules are shown now */
async function updateRulePriorities() {
  const updates = [...document.querySelectorAll('#rulesList .rule-card')]
    .map((card, index) => ({ id: card.dataset.ruleId, priority: index + 1 }));
  await changeRules({ action: 'patchRules', updates }, t('dashboard_rules_prioritiesUpdated'));
}

// Show test results in a modal
function showTestResultsModal(tabs, rule) {
  // Remove any existing modal
  const existingModal = document.getElementById('testResultsModal');
  if (existingModal) {
    existingModal.remove();
  }
  
  // Create modal HTML
  const modal = document.createElement('div');
  modal.id = 'testResultsModal';
  modal.className = 'modal-overlay';
  modal.style.cssText = 'display: flex; align-items: center; justify-content: center; z-index: 10000;';
  
  const tabsList = tabs.map(tab => {
    return `
      <div style="padding: 10px; border-bottom: 1px solid #e0e0e0; display: flex; align-items: center; gap: 10px;">
        <img src="${escapeHtml(getFaviconUrl(tab.url))}"
             style="width: 16px; height: 16px; flex-shrink: 0;">
        <div style="flex: 1; min-width: 0;">
          <div style="font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(tab.title || t('dashboard_rules_untitled'))}</div>
          <div style="font-size: 12px; color: #666; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(tab.url)}</div>
          ${tab.isDupe ? `<span style="font-size: 11px; color: #dc3545; font-weight: 500;">${t('dashboard_rules_duplicateTag')}</span>` : ''}
        </div>
      </div>
    `;
  }).join('');
  
  modal.innerHTML = `
    <div class="modal-content" style="max-width: 600px; max-height: 80vh; display: flex; flex-direction: column;">
      <div class="modal-header">
        <h2>${t('dashboard_rules_testResultsTitle', escapeHtml(rule.name))}</h2>
        <button class="modal-close" id="testResultsCloseBtn">&times;</button>
      </div>
      <div class="modal-body" style="padding: 0; flex: 1; overflow-y: auto;">
        <div style="padding: 16px; background: #f8f9fa; border-bottom: 1px solid #e0e0e0;">
          <strong>${tPlural('dashboard_rules_wouldBeAffected', tabs.length)}</strong>
        </div>
        <div>
          ${tabsList}
        </div>
      </div>
      <div class="modal-footer" style="padding: 16px; display: flex; gap: 10px; justify-content: flex-end;">
        <button class="btn btn-secondary" id="testResultsCancelBtn">${t('common_close')}</button>
        <button class="btn btn-primary" id="testResultsExecuteBtn">${t('dashboard_rules_executeRule')}</button>
      </div>
    </div>
  `;
  
  document.body.appendChild(modal);

  const close = () => {
    closeDialog(modal);
    modal.remove();
  };
  openDialog(modal, close);

  modal.querySelector('#testResultsCloseBtn').addEventListener('click', close);
  modal.querySelector('#testResultsCancelBtn').addEventListener('click', close);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) close();
  });
  modal.querySelector('#testResultsExecuteBtn').addEventListener('click', () => {
    close();
    runRule(rule.id);
  });
}

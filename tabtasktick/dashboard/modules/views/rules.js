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
  isUntilWeekend,
  normalizeAction
} from '../../../lib/action-validator.js';
import { convertOldConditions } from '../../../lib/migrate-rules.js';
import { getTrigger } from '../../../lib/scheduler.js';
import { splitDuration } from '../../../lib/utils/time.js';
import { isGroup, simplifyConditions } from '../../../services/selection/ruleConditions.js';
import { getDefaultFlags } from '../../../services/selection/ruleProtection.js';
import { describeConditions, getSubjectLabel } from '../../../services/utils/conditionFormatter.js';
import { getRuleTemplates } from '../../../services/utils/ruleTemplates.js';
import { describeProtection } from '../../../services/utils/ruleProtectionFormatter.js';
import { describeTabLimit } from '../../../services/utils/tabLimitFormatter.js';
import { formatActionCounts } from '../../../services/utils/activityFormatter.js';
import { t, tPlural } from '../../../services/utils/i18n.js';
import { escapeHtml } from '../../../services/utils/html.js';
import { getFaviconUrl } from '../../../services/utils/favicon.js';
import { safeAsyncListener } from '../../../services/utils/listeners.js';
import { sendMessage } from '../../../services/utils/messages.js';
import { getChangedFields } from '../../../services/utils/changedFields.js';
import { readProtection, showProtection, updateProtection } from './rule-protection.js';
import { isValidTabLimit, readTabLimit, showTabLimit, updateTabLimit } from './rule-tab-limit.js';

let weekResults = new Map(); // ID of a rule -> what it did in the last seven days, as action -> number of tabs

/** Show the rules as the background has them */
async function refreshRules() {
  const [rules] = await Promise.all([sendMessage({ action: 'getRules' }), loadWeekResults()]);
  state.set('currentRules', rules || []);
  updateRulesUI();
}

async function loadWeekResults() {
  try {
    const results = await sendMessage({ action: 'getRuleResults' });
    weekResults = new Map(results.map(({ ruleId, counts }) => [ruleId, counts]));
  } catch (error) {
    console.error('Failed to load what the rules did:', error); // The rules are shown all the same
  }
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

/** Keep the page up to date: rules run while it is open, and a "once" rule is switched off when it has run */
function watchRules() {
  if (isWatchingRules) return;
  isWatchingRules = true;
  chrome.storage.onChanged.addListener(safeAsyncListener(async (changes, area) => {
    if (area !== 'local') return;
    if (changes.rules) {
      state.set('currentRules', changes.rules.newValue || []);
      updateRulesUI();
    }
    if (changes.ruleResults) {
      // Only the texts: the user may be dragging a card
      await loadWeekResults();
      updateWeekTexts();
      await loadTemplatePreviews();
    }
  }));
}

/** When the user comes to the page */
export async function loadRulesView() {
  console.log('Loading rules view...');
  watchRules();

  try {
    toggleAddRulePanel(false);
    await refreshRules();
    setupRulesEventListeners();
  } catch (error) {
    console.error('Failed to load rules:', error);
  }
}

/** Brings the page up to date while the user is on it */
export async function refreshRulesView() {
  if (document.querySelector('#rulesList .dragging')) return;
  try {
    await refreshRules();
    await loadTemplatePreviews();
  } catch (error) {
    console.error('Failed to load rules:', error);
  }
}

let latestUpdate = 0;

export async function updateRulesUI() {
  const rulesList = document.getElementById('rulesList');
  const emptyState = document.getElementById('rulesEmptyState');

  // Show/hide empty state
  const rules = state.get('currentRules') || [];
  document.querySelector('#rules .rules-header').hidden = rules.length === 0;
  if (rules.length === 0) {
    emptyState.style.display = document.getElementById('addRulePanel').hidden ? 'flex' : 'none';
    rulesList.style.display = 'none';
  } else {
    emptyState.style.display = 'none';
    rulesList.style.display = '';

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
    const focused = rulesList.contains(document.activeElement) ? document.activeElement : null;
    const focusedRuleId = focused?.closest('.rule-card').dataset.ruleId;
    rulesList.replaceChildren(...ruleCards);
    if (focused) { // The user goes on from there with the keyboard
      getRuleCard(focusedRuleId)?.querySelector(`[data-action="${focused.dataset.action}"]`)?.focus({ preventScroll: true });
    }
  }

  renderTemplates();
}

async function createRuleCard(rule) {
  const protection = describeProtection(rule);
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
        <p class="rule-week">${escapeHtml(describeWeek(rule))}</p>
      </div>
      <div class="rule-actions">
        <label class="switch rule-switch" title="${rule.enabled ? t('dashboard_rules_disableRule') : t('dashboard_rules_enableRule')}">
          <input type="checkbox" class="rule-toggle" data-action="toggle" data-rule-id="${escapeHtml(rule.id)}" ${rule.enabled ? 'checked' : ''}>
          <span class="slider"></span>
        </label>
        <button class="btn-small" data-action="test" title="${t('dashboard_rules_testRuleTitle')}">${t('dashboard_rules_testRule')}</button>
        <button class="btn-small" data-action="run" title="${t('dashboard_rules_runRuleTitle')}">${t('dashboard_rules_runRule')}</button>
        <button class="btn-small" data-action="edit">${t('common_edit')}</button>
        <button class="btn-small" data-action="delete">${t('common_delete')}</button>
      </div>
    </div>
    ${rule.switchedOffByUpdate && !rule.enabled ? `<p class="rule-note">${t('dashboard_rules_switchedOffByUpdate')}</p>` : ''}
    <div class="rule-details">
      <div class="rule-condition">
        <strong>${t('dashboard_rules_cardWhen')}</strong> ${escapeHtml(describeRuleConditions(getConditions(rule), Boolean(rule.tabLimit)))}
      </div>
      <div class="rule-action">
        <strong>${t('dashboard_rules_cardThen')}</strong> ${escapeHtml(getActionDescription(rule))}
      </div>
      ${protection ? `
        <div class="rule-protection">
          <strong>${t('dashboard_rules_protect_card')}</strong> ${escapeHtml(protection)}
        </div>` : ''}
      ${rule.tabLimit ? `
        <div class="rule-limit">
          <strong>${t('dashboard_rules_limit_card')}</strong> ${escapeHtml(describeTabLimit(rule))}
        </div>` : ''}
      ${triggerInfoHTML}
    </div>
  `;

  return card;
}

/** What a rule did in the last seven days, in words */
function describeWeek({ id, enabled }) {
  if (weekResults.has(id)) return t('dashboard_rules_thisWeek', formatActionCounts(weekResults.get(id)));
  return enabled ? t('dashboard_rules_nothingThisWeek') : t('dashboard_rules_switchedOff');
}

function updateWeekTexts() {
  for (const rule of state.get('currentRules')) {
    const card = getRuleCard(rule.id);
    if (card) card.querySelector('.rule-week').textContent = describeWeek(rule);
  }
}

const getRuleCard = ruleId => [...document.querySelectorAll('#rulesList .rule-card')].find(card => card.dataset.ruleId === ruleId);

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
      ? ` <span style="color: var(--text-neutral-secondary);">${t('dashboard_rules_nextRun', nextRunTime)}</span>`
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

/** What a template would do now. By the type of its action */
const WOULD_DO = {
  close: 'dashboard_rules_wouldClose',
  'close-duplicates': 'dashboard_rules_wouldClose',
  group: 'dashboard_rules_wouldGroup',
  snooze: 'dashboard_rules_wouldSnooze',
  suspend: 'dashboard_rules_wouldSuspend'
};

let templatePreviews = new Map(); // ID of a template -> what it would do now
let addedTemplateIds = new Set(); // Added since the panel was opened: they stay there until it is closed

/** Opens or closes the list of templates */
function toggleAddRulePanel(isOpen) {
  const addRuleBtn = document.getElementById('addRuleBtn');
  document.getElementById('addRulePanel').hidden = !isOpen;
  addRuleBtn.setAttribute('aria-expanded', String(isOpen));
  addRuleBtn.textContent = isOpen ? t('dashboard_rules_addRuleDone') : t('dashboard_rules_addRule');
  if (!isOpen) return;

  addedTemplateIds = new Set();
  templatePreviews = new Map();
  renderTemplates();
  loadTemplatePreviews();
}

/** Finds out what the templates would do now. Until then, the list says nothing about it */
async function loadTemplatePreviews() {
  if (document.getElementById('addRulePanel').hidden) return;
  try {
    const previews = await sendMessage({ action: 'getTemplatePreviews' });
    templatePreviews = new Map(previews.map(preview => [preview.id, preview]));
    renderTemplates();
  } catch (error) {
    console.error('Failed to find out what the templates would do:', error);
  }
}

function renderTemplates() {
  if (document.getElementById('addRulePanel').hidden) return;
  const list = document.getElementById('ruleTemplates');
  const installedIds = new Set(state.get('currentRules').map(rule => rule.originalSampleId));
  const isAdded = ({ id }) => installedIds.has(id) && addedTemplateIds.has(id);
  const templates = getRuleTemplates().filter(template => !installedIds.has(template.id) || isAdded(template));

  const focusedId = list.contains(document.activeElement) && document.activeElement.closest('.rule-template').dataset.templateId;
  list.innerHTML = templates.length > 0
    ? templates.map(template => renderTemplate(template, isAdded(template))).join('')
    : `<li class="rule-template">${t('dashboard_rules_allTemplatesInstalled')}</li>`;
  if (focusedId) { // The user goes on from there with the keyboard
    [...list.children].find(item => item.dataset.templateId === focusedId)?.querySelector('button').focus();
  }
}

function renderTemplate({ id, name, description }, isAdded) {
  const preview = templatePreviews.get(id);
  const wouldDo = preview?.tabs > 0 ? tPlural(WOULD_DO[preview.action], preview.tabs) : t('dashboard_rules_wouldDoNothing');
  return `
    <li class="rule-template" data-template-id="${escapeHtml(id)}">
      <div class="rule-template-text">
        <strong>${escapeHtml(name)}</strong>
        <span>${escapeHtml(description)}</span>
      </div>
      ${isAdded ? `
        <span class="rule-template-added">${t('dashboard_rules_added')}</span>
        <button class="btn-small" data-action="show">${t('dashboard_rules_showRule')}</button>
      ` : `
        <span class="rule-template-now ${preview?.tabs > 0 ? 'has-tabs' : ''}">${preview ? escapeHtml(wouldDo) : ''}</span>
        <button class="btn-small" data-action="add">${t('dashboard_rules_addTemplate')}</button>
      `}
    </li>
  `;
}

/** Shows the user where the rule is that they have just added */
function showRuleOfTemplate(templateId) {
  const rule = state.get('currentRules').find(({ originalSampleId }) => originalSampleId === templateId);
  const card = getRuleCard(rule.id);
  card.scrollIntoView({ block: 'center' });
  card.querySelector('.rule-toggle').focus({ preventScroll: true });
  card.classList.add('shown');
  card.addEventListener('animationend', () => card.classList.remove('shown'), { once: true });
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

/** The conditions of a rule in the form of the rule editor, whatever form they are stored in */
function getConditions(rule) {
  const conditions = simplifyConditions(convertOldConditions(rule?.when ?? rule?.conditions ?? { all: [] }));
  return isGroup(conditions) ? conditions : { all: [conditions] };
}

/** A rule that has a tab limit can do without conditions */
function describeRuleConditions(conditions, hasLimit) {
  return hasLimit && conditions.all?.length === 0 ? t('dashboard_rules_limit_everyTab') : describeConditions(conditions);
}

/** The conditions in the editor. Without any, they are for every tab, also under "any" and "none" */
function readConditions(conditions = conditionsBuilder.getConditions()) {
  return Object.values(conditions).flat().length === 0 ? { all: [] } : conditions;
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
    suspend: t('dashboard_rules_action_suspend')
  };
  return labels[type] || type;
}

/** Which copy "Close duplicates" leaves open. Rules that were not written with the editor can have others */
const KEEPS = {
  oldest: 'dashboard_rules_actionKeepOldest',
  newest: 'dashboard_rules_actionKeepNewest',
  none: 'dashboard_rules_actionKeepNone'
};

const GROUPS_BY = {
  domain: 'dashboard_rules_actionByDomain',
  category: 'dashboard_rules_actionByCategory',
  window: 'dashboard_rules_actionByWindow'
};

function getActionDescription(rule) {
  const actions = [rule.then ?? rule.actions ?? []].flat().map(normalizeAction);
  if (actions.length === 0) return t('dashboard_rules_actionNoActions');

  return actions.map(action => {
    let desc = getActionLabel(action.type);

    // Add parameters
    if (action.scope === 'per-window') desc += ` ${t('dashboard_rules_actionInEachWindow')}`;
    if (action.keep) desc += ` ${KEEPS[action.keep] ? t(KEEPS[action.keep]) : t('dashboard_rules_actionKeep', String(action.keep))}`;
    if (action.name) desc += ` ${t('dashboard_rules_actionGroupName', action.name)}`; // It decides, as in the rules engine
    else if (GROUPS_BY[action.group_by]) desc += ` ${t(GROUPS_BY[action.group_by])}`;
    if (action.type === 'snooze') {
      desc += ` ${isUntilWeekend(action) ? t('dashboard_rules_actionUntilWeekend') : t('dashboard_rules_actionFor', String(getSnoozeDuration(action)))}`;
    }

    return desc;
  }).join(', ');
}

export function setupRulesEventListeners() {
  // Opens and closes the list of templates
  const addRuleBtn = document.getElementById('addRuleBtn');
  if (!addRuleBtn.hasListener) {
    addRuleBtn.addEventListener('click', () => {
      toggleAddRulePanel(document.getElementById('addRulePanel').hidden);
      updateRulesUI(); // The panel takes the place of the empty state
    });
    addRuleBtn.hasListener = true;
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
      toggleAddRulePanel(false);
      updateRulesUI();
    });
    addCustomBtn.hasListener = true;
  }

  // Test all rules button
  const testAllBtn = document.getElementById('testAllRulesBtn');
  if (testAllBtn && !testAllBtn.hasListener) {
    testAllBtn.addEventListener('click', () => testAllRules());
    testAllBtn.hasListener = true;
  }

  // Create first rule button (in empty state)
  const createFirstBtn = document.getElementById('createFirstRuleBtn');
  if (createFirstBtn && !createFirstBtn.hasListener) {
    createFirstBtn.addEventListener('click', () => addRuleBtn.click());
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
        updateEditorBoxes();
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

  const ruleTemplates = document.getElementById('ruleTemplates');
  if (!ruleTemplates.hasListener) {
    ruleTemplates.addEventListener('click', async (e) => {
      const button = e.target.closest('button[data-action]');
      if (!button) return;
      const { templateId } = button.closest('.rule-template').dataset;
      if (button.dataset.action === 'show') {
        showRuleOfTemplate(templateId);
        return;
      }
      if (addedTemplateIds.has(templateId)) return; // Second click. A disabled button would lose the focus
      await installTemplate(getRuleTemplates().find(({ id }) => id === templateId));
    });
    ruleTemplates.hasListener = true;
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
        const action = currentActions[parseInt(target.dataset.actionIndex)];
        updateSnoozeDuration(action, { unit: target.value });
        showSnoozeFields(target.closest('.snooze-duration'), action);
      }

      if (target.dataset.actionIndex !== undefined) updateEditorBoxes();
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

async function installTemplate({ id: originalSampleId, ...template }) {
  const rule = {
    ...template,
    originalSampleId,
    enabled: false, // Some close tabs, so the user looks at the rule before it runs
    createdAt: Date.now()
  };
  addedTemplateIds.add(originalSampleId);
  const isDone = await changeRules({ action: 'addRule', rule }, t('dashboard_rules_templateAdded'));
  if (!isDone) addedTemplateIds.delete(originalSampleId);
}

// Store the conditions builder instance
let conditionsBuilder = null;
let currentActions = [];
let editedRule = null; // As it was when the editor was opened. It can have parts that the editor does not show
let shownFields = null; // What the fields said when the editor was opened

/** What a new rule leaves alone, as the settings say now: they can have been changed on another page */
async function getNewRuleFlags() {
  try {
    const { settings } = await sendMessage({ action: 'getSettings' });
    return getDefaultFlags(settings);
  } catch (error) {
    console.error('Failed to load the settings:', error);
    return getDefaultFlags({});
  }
}

/**
 * Opens the rule editor
 *
 * @param {Object|null} [rule] - A stored rule, or one without an ID that is only filled in
 */
export async function openRuleModal(rule = null) {
  const flags = rule?.id ? rule.flags : { ...await getNewRuleFlags(), ...rule?.flags };
  const modal = document.getElementById('ruleModal');
  const modalTitle = document.getElementById('ruleModalTitle');

  // Edit a copy, so that nothing changes if the user cancels
  rule = structuredClone(rule);
  editedRule = rule;

  // Update modal title
  modalTitle.textContent = rule ? t('dashboard_rules_modalTitleEdit') : t('dashboard_rules_modalTitleCreate');

  // Store editing state
  state.set('editingRuleId', rule?.id || null);

  // Reset form elements
  document.getElementById('ruleName').value = rule?.name || '';
  document.getElementById('ruleEnabled').checked = rule ? rule.enabled : true;
  
  // Initialize conditions builder
  const conditionsContainer = document.getElementById('conditionsContainer');
  
  showProtection(flags, { isNew: !rule?.id, onChange: updateEditorBoxes });
  showTabLimit(rule?.tabLimit ?? null, () => {
    conditionsBuilder.updatePreview();
    updateEditorBoxes();
  });

  // Create new conditions builder instance
  conditionsBuilder?.destroy(); // Its listeners are on the container, which stays
  conditionsBuilder = new ConditionsBuilder(conditionsContainer, getConditions(rule), {
    previewSelector: '#conditionPreview',
    canBeEmpty: () => readTabLimit() !== null,
    describe: conditions => describeRuleConditions(readConditions(conditions), readTabLimit() !== null),
    onChange: updateEditorBoxes
  });
  
  // Initialize actions
  currentActions = [rule?.then ?? rule?.actions ?? []].flat().map(normalizeAction);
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
  updateEditorBoxes();

  openDialog(modal, closeRuleModal);
}

/** The protection depends on what the rule does, and the tab limit says what it would do now */
function updateEditorBoxes() {
  const rule = { ...editedRule, ...readRuleFields() };
  updateProtection(rule);
  updateTabLimit(rule, hasValidConditions());
}

function hasValidConditions() {
  const isEmpty = readConditions().all?.length === 0;
  return isEmpty ? readTabLimit() !== null : conditionsBuilder.validate().valid;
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
    const isWeekend = duration.unit === WEEKEND;
    return `
        <label class="snooze-duration"><span>${isWeekend ? t('dashboard_rules_paramSnooze') : t('dashboard_rules_paramSnoozeFor')}</span>
          <input type="number" value="${escapeHtml(duration.value)}" min="1" ${isWeekend ? 'hidden' : ''}
            data-action-index="${currentActions.indexOf(action)}" data-param="snooze-value" class="action-param-snooze-value">
          <select data-action-index="${currentActions.indexOf(action)}" data-param="snooze-unit" class="action-param-snooze-unit">
            <option value="m" ${duration.unit === 'm' ? 'selected' : ''}>${t('dashboard_rules_paramUnitMinutes')}</option>
            <option value="h" ${duration.unit === 'h' ? 'selected' : ''}>${t('dashboard_rules_paramUnitHours')}</option>
            <option value="d" ${duration.unit === 'd' ? 'selected' : ''}>${t('dashboard_rules_paramUnitDays')}</option>
            <option value="${WEEKEND}" ${isWeekend ? 'selected' : ''}>${t('dashboard_rules_actionUntilWeekend')}</option>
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

/** Stands in the list of units, but needs no number */
const WEEKEND = 'weekend';

/** The duration of a snooze action as a number and a unit */
function getSnoozeFields(action) {
  if (isUntilWeekend(action)) return { value: 1, unit: WEEKEND };
  return splitDuration(getSnoozeDuration(action)) || { value: 1, unit: 'h' };
}

/** Shows the number only if the unit needs one */
function showSnoozeFields(label, action) {
  const isWeekend = isUntilWeekend(action);
  label.querySelector('span').textContent = isWeekend ? t('dashboard_rules_paramSnooze') : t('dashboard_rules_paramSnoozeFor');
  label.querySelector('.action-param-snooze-value').hidden = isWeekend;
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
  delete action.for;
  delete action.until; // Older versions saved durations here as well
  if (unit === WEEKEND) action.until = WEEKEND;
  else action.for = `${value}${unit}`;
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
          <input type="number" id="debounceDuration" value="2" min="0.1" max="60" step="0.1" style="width: 60px; padding: 4px 8px; border: 1px solid var(--border-neutral); border-radius: 4px;">
          <span style="font-size: 13px; color: var(--text-neutral-secondary);">${t('dashboard_rules_triggerSeconds')}</span>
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
    updateEditorBoxes();
    close();
  });

  document.body.appendChild(modal);
  openDialog(modal, close);
}

export function closeRuleModal() {
  closeDialog(document.getElementById('ruleModal'));
  state.set('editingRuleId', null);
  
  // Clean up conditions builder
  conditionsBuilder?.destroy();
  conditionsBuilder = null;
  
  // Reset actions
  currentActions = [];
  editedRule = null;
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

  if (!hasValidConditions()) {
    alert(t('dashboard_rules_invalidConditions', getConditionProblemText(conditionsBuilder.validate())));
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
  if (!isValidTabLimit(fields.tabLimit)) {
    alert(t('dashboard_rules_limit_enterCount'));
    return;
  }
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
 * description or other flags.
 */
function readRuleFields() {
  return structuredClone({
    name: document.getElementById('ruleName').value.trim(),
    enabled: document.getElementById('ruleEnabled').checked,
    when: readConditions(),
    then: sortActionsByPriority(currentActions), // For optimal execution
    flags: { ...editedRule?.flags, ...readProtection() },
    tabLimit: readTabLimit(),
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

  const btn = getRuleCard(ruleId)?.querySelector('button[data-action="run"]');
  if (btn) btn.disabled = true;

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
        result.isBelowLimit ? t('dashboard_rules_limit_notExceeded') : t('dashboard_rules_ruleExecuted', actionMessage),
        notificationType
      );
    } else {
      showNotification(t('dashboard_rules_ruleExecutionFailed', result.error), 'error');
    }
  } catch (error) {
    showNotification(t('dashboard_rules_ruleExecutionError', error.message), 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

export async function testRule(ruleId) {
  const rule = state.get('currentRules').find(r => r.id === ruleId);
  if (!rule) return;
  
  const btn = getRuleCard(ruleId)?.querySelector('button[data-action="test"]');
  if (btn) btn.disabled = true;
  
  try {
    const result = await sendMessage({
      action: 'previewRule',
      ruleId: ruleId
    });
    
    if (result.success) {
      const count = result.affectedCount;
      const notificationType = count > 0 ? 'success' : 'info';
      const getReason = () => {
        if (result.tabLimit?.tooMany === 0) return t('dashboard_rules_limit_notExceeded');
        return result.unchangedCount > 0
          ? tPlural('dashboard_rules_previewUnchanged', result.unchangedCount)
          : t('dashboard_rules_previewNoMatch');
      };
      const message = count > 0 ? tPlural('dashboard_rules_previewAffected', count) : getReason();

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

  if (btn) btn.disabled = false;
}

export async function testAllRules() {
  const enabledRules = state.get('currentRules').filter(r => r.enabled);
  if (enabledRules.length === 0) {
    showNotification(t('dashboard_rules_noEnabledToTest'), 'info');
    return;
  }

  const btn = document.getElementById('testAllRulesBtn');
  btn.disabled = true;
  btn.textContent = t('dashboard_rules_testing');
  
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
  
  btn.disabled = false;
  btn.textContent = t('dashboard_rules_testAll');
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
      <div style="padding: 10px; border-bottom: 1px solid var(--border-neutral); display: flex; align-items: center; gap: 10px;">
        <img src="${escapeHtml(getFaviconUrl(tab.url))}"
             style="width: 16px; height: 16px; flex-shrink: 0;">
        <div style="flex: 1; min-width: 0;">
          <div style="font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(tab.title || t('dashboard_rules_untitled'))}</div>
          <div style="font-size: 12px; color: var(--text-neutral-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(tab.url)}</div>
          ${tab.isDupe ? `<span style="font-size: 11px; color: var(--danger-text); font-weight: 500;">${t('dashboard_rules_duplicateTag')}</span>` : ''}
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
        <div style="padding: 16px; background: var(--bg-secondary); border-bottom: 1px solid var(--border-neutral);">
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

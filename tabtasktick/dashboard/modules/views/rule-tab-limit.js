// The "Tab limit" box of the rule editor
// Shows and reads the fields, and says what the rule would do now

import { getLimitEffect } from '../../../services/selection/tabLimit.js';
import { describeCountedTabs, describeLimitResult } from '../../../services/utils/tabLimitFormatter.js';
import { t } from '../../../services/utils/i18n.js';
import { sendMessage } from '../../../services/utils/messages.js';

const DEFAULTS = { count: 100, scope: 'all', onlyAsNeeded: true };
const PREVIEW_DELAY_MS = 200; // While the user is typing

const getBox = () => document.getElementById('tabLimit');
let previewTimer = null;
let latestPreview = 0;

/**
 * Shows the limit of a rule
 *
 * @param {Object|null} tabLimit - `tabLimit` of the rule
 * @param {Function} onChange - Called after the user has changed something in the box
 */
export function showTabLimit(tabLimit, onChange) {
  const { count, scope, onlyAsNeeded } = { ...DEFAULTS, ...tabLimit };
  const box = getBox();

  box.innerHTML = `
    <legend>${t('dashboard_rules_limit_title')}</legend>
    <label class="tab-limit-sentence">
      <input type="checkbox" id="tabLimitOn" ${tabLimit ? 'checked' : ''}>
      <span>${t('dashboard_rules_limit_sentence', [
    `<input type="number" id="tabLimitCount" min="1" step="1" aria-label="${t('dashboard_rules_limit_count')}">`,
    `<select id="tabLimitScope" aria-label="${t('dashboard_rules_limit_scope')}">
          <option value="all">${t('dashboard_rules_limit_scopeAll')}</option>
          <option value="window">${t('dashboard_rules_limit_scopeWindow')}</option>
        </select>`
  ])}</span>
    </label>
    <div class="tab-limit-details">
      <div class="tab-limit-choice">
        <label><input type="radio" name="tabLimitAmount" value="needed" ${onlyAsNeeded ? 'checked' : ''}> ${t('dashboard_rules_limit_needed')}</label>
        <label><input type="radio" name="tabLimitAmount" value="every" ${onlyAsNeeded ? '' : 'checked'}> ${t('dashboard_rules_limit_every')}</label>
      </div>
      <p class="help-text"></p>
      <p class="tab-limit-result" role="status"></p>
    </div>
  `;
  box.querySelector('#tabLimitCount').value = count;
  box.querySelector('#tabLimitScope').value = scope;
  box.oninput = onChange; // Not addEventListener: the box stays when the next rule is opened
}

/** The limit as the fields have it, or null without one. `count` is NaN or no whole number if it is not valid */
export function readTabLimit() {
  const box = getBox();
  if (!box.querySelector('#tabLimitOn').checked) return null;
  return {
    count: box.querySelector('#tabLimitCount').valueAsNumber,
    scope: box.querySelector('#tabLimitScope').value,
    onlyAsNeeded: box.querySelector('input[value="needed"]').checked
  };
}

export function isValidTabLimit(tabLimit) {
  return tabLimit === null || (Number.isInteger(tabLimit.count) && tabLimit.count > 0);
}

/**
 * Brings the box in line with the rest of the editor, and says what the rule would do now
 *
 * @param {Object} rule - The rule as it is in the editor
 * @param {boolean} hasValidConditions - Whether its conditions can be saved
 */
export function updateTabLimit(rule, hasValidConditions) {
  const box = getBox();
  const { tabLimit } = rule;
  box.querySelector('#tabLimitCount').disabled = !tabLimit;
  box.querySelector('#tabLimitScope').disabled = !tabLimit;
  box.querySelector('.tab-limit-details').hidden = !tabLimit;

  clearTimeout(previewTimer);
  const preview = ++latestPreview; // Later answers to earlier questions are ignored
  if (!tabLimit) return;

  box.querySelector('.tab-limit-choice').hidden = !getLimitEffect(rule);
  box.querySelector('.help-text').textContent = describeCountedTabs(rule);

  const show = text => {
    if (preview === latestPreview && box.isConnected) box.querySelector('.tab-limit-result').textContent = text;
  };
  if (!isValidTabLimit(tabLimit)) return show(t('dashboard_rules_limit_enterCount'));
  if (!hasValidConditions) return show(t('dashboard_rules_limit_completeConditions'));

  previewTimer = setTimeout(async () => {
    try {
      show(describeLimitResult(rule, await sendMessage({ action: 'previewRule', rule })));
    } catch (error) {
      console.error('Failed to preview the tab limit:', error);
      show(t('dashboard_rules_unableToPreview'));
    }
  }, PREVIEW_DELAY_MS);
}

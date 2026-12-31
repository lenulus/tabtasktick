// The "Protection" box of the rule editor
// Shows and reads what a rule leaves alone: pinned tabs, and tabs in groups

import { getReasonWithoutEffect, PROTECTIONS } from '../../../services/selection/ruleProtection.js';
import { explainProtection } from '../../../services/utils/ruleProtectionFormatter.js';
import { t } from '../../../services/utils/i18n.js';
import { escapeHtml } from '../../../services/utils/html.js';

const getBox = () => document.getElementById('ruleProtection');
const getOption = flag => getBox().querySelector(`[data-flag="${flag}"]`);

/**
 * Shows what a rule leaves alone
 *
 * @param {Object} [flags] - `flags` of the rule
 * @param {Object} options
 * @param {boolean} options.isNew - Whether they come from the settings, because the rule is new
 * @param {Function} options.onChange - Called after the user has changed something in the box
 */
export function showProtection(flags, { isNew, onChange }) {
  const labels = { skipPinned: t('dashboard_rules_protect_pinned'), keepGroups: t('dashboard_rules_protect_groups') };
  const box = getBox();
  box.innerHTML = `
    <legend>${t('dashboard_rules_protect_title')}</legend>
    ${PROTECTIONS.map(({ flag }) => `
      <div class="protection-option" data-flag="${escapeHtml(flag)}">
        <label>
          <input type="checkbox" aria-describedby="${escapeHtml(flag)}Help" ${flags?.[flag] ? 'checked' : ''}>
          ${escapeHtml(labels[flag])}
        </label>
        <p class="help-text" id="${escapeHtml(flag)}Help"></p>
      </div>
    `).join('')}
    ${isNew ? `<p class="help-text">${t('dashboard_rules_protect_fromSettings')}</p>` : ''}
  `;
  box.oninput = onChange; // Not addEventListener: the box stays when the next rule is opened
}

/** The flags as the options have them. An option that makes no difference keeps its value */
export function readProtection() {
  return Object.fromEntries(PROTECTIONS.map(({ flag }) => [flag, getOption(flag).querySelector('input').checked]));
}

/**
 * Brings the box in line with the rest of the editor. An option that makes no difference is neither on
 * nor off, and says why. The one for groups is hidden if the rule groups no tabs.
 *
 * @param {Object} rule - The rule as it is in the editor
 */
export function updateProtection(rule) {
  for (const { flag } of PROTECTIONS) {
    const reason = getReasonWithoutEffect(rule, flag);
    const option = getOption(flag);
    option.hidden = reason === 'noGrouping';
    option.querySelector('input').disabled = reason !== null;
    option.querySelector('input').indeterminate = reason !== null;
    option.querySelector('.help-text').textContent = explainProtection(rule, flag);
  }
}

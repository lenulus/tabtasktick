// "Update your rules too?"
// The settings about pinned tabs and groups are what new rules start with. The rules that exist keep
// what they have, so the user is asked about those that would now differ from the setting

import { selectRulesToUpdate } from '../services/selection/ruleProtection.js';
import { sendMessage } from '../services/utils/messages.js';
import { tPlural } from '../services/utils/i18n.js';

const QUESTIONS = {
  skipPinned: ['options_updateRules_pinnedOff', 'options_updateRules_pinnedOn'],
  keepGroups: ['options_updateRules_groupsOff', 'options_updateRules_groupsOn']
};

/**
 * Asks whether the rules should do the same as a setting that was just changed, and updates them
 *
 * @param {'skipPinned'|'keepGroups'} flag - See ruleProtection.js
 * @param {boolean} value - The new value of the setting
 * @returns {Promise<boolean>} Whether rules were updated. Without any that differ, nothing is asked
 */
export async function askToUpdateRules(flag, value) {
  const rules = selectRulesToUpdate(await sendMessage({ action: 'getRules' }), flag, value);
  if (rules.length === 0) return false;

  const dialog = document.getElementById('updateRulesDialog');
  dialog.querySelector('.dialog-question').textContent = tPlural(QUESTIONS[flag][Number(value)], rules.length);
  dialog.querySelector('.dialog-rules').replaceChildren(...rules.map(rule => {
    const item = document.createElement('li');
    item.textContent = rule.name;
    return item;
  }));
  dialog.querySelector('[value="update"]').textContent = tPlural('options_updateRules_update', rules.length);

  dialog.returnValue = ''; // Stays as it is when the dialog is closed with Escape
  dialog.showModal();
  do {
    await new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
  } while (dialog.open); // Chrome reports late that a dialog was closed: this was the question before
  if (dialog.returnValue !== 'update') return false;

  await sendMessage({ action: 'setRuleProtection', ruleIds: rules.map(rule => rule.id), flag, value });
  return true;
}

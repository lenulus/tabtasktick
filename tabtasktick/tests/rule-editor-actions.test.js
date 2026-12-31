/**
 * The rule editor and the engine have to agree on actions: whatever can be chosen in the editor has
 * to do something when the rule runs.
 */

import { jest } from '@jest/globals';
import { openRuleModal, saveRule, setupRulesEventListeners } from '../dashboard/modules/views/rules.js';
import { getCompatibleActions } from '../lib/action-validator.js';
import { runRules } from '../lib/engine.v2.services.js';
import { createFakeBrowser } from './utils/fake-browser.js';

const { i18n } = chrome;
let browser, savedRule;

beforeEach(() => {
  document.body.innerHTML = `
    <div id="ruleModal" class="modal">
      <h3 id="ruleModalTitle"></h3>
      <input id="ruleName">
      <div id="conditionsContainer"></div>
      <div id="conditionPreview"></div>
      <div id="actionsContainer"></div>
      <fieldset id="ruleProtection"></fieldset>
      <fieldset id="tabLimit"></fieldset>
      <button id="addActionBtn"></button>
      <select id="triggerType"><option value="manual"></option></select>
      <div id="triggerParams"></div>
      <input type="checkbox" id="ruleEnabled">
      <button id="saveRuleBtn"></button>
    </div>
    <div id="rules">
      <button id="addRuleBtn"></button>
      <div id="addRulePanel" hidden><ul id="ruleTemplates"></ul></div>
      <div class="rules-header"></div>
      <div id="rulesList"></div>
      <div id="rulesEmptyState"></div>
    </div>`;
  browser = createFakeBrowser();
  savedRule = null;
  globalThis.chrome = {
    ...browser.chrome,
    i18n,
    runtime: {
      sendMessage: async ({ action, rule }) => {
        if (action === 'addRule') savedRule = structuredClone(rule);
        if (action === 'getSettings') return { settings: { skipPinnedByDefault: false, keepGroupsByDefault: false } };
        return ['getRules', 'getRuleResults'].includes(action) ? [] : { success: true };
      }
    }
  };
  window.alert = jest.fn();
});

/** Creates a rule with one action in the editor. `choose` can change the fields of the action */
async function createRule(type, choose = () => {}) {
  setupRulesEventListeners();
  await openRuleModal({ name: 'Rule', enabled: true, when: { all: [{ subject: 'url', operator: 'contains', value: 'github.com' }] }, then: [], trigger: { type: 'manual' } });
  document.getElementById('addActionBtn').click();
  document.getElementById('newActionType').value = type;
  document.querySelector('.add-action-confirm').click();
  choose();
  await saveRule();
  expect(window.alert).not.toHaveBeenCalled();
  return savedRule;
}

/** Opens two copies of a page and another one, and a second window that the user works in */
async function openTabs({ pinned, muted }) {
  const { tabIds } = browser.openWindow(['https://github.com/', 'https://github.com/', 'https://github.com/2', 'https://b.test/']);
  browser.openWindow(['https://c.test/'], { focused: true });
  for (const id of tabIds) await chrome.tabs.update(id, { pinned, muted, mutedInfo: { muted } });
}

async function run(rule) {
  const { rules, errors } = await runRules([rule], { chrome });
  expect(errors).toEqual([]);
  return rules[0].actions;
}

test.each(getCompatibleActions([]))('"%s" does something, with every option', async type => {
  await createRule(type);
  const options = [...document.querySelectorAll('#actionsContainer select[data-param]')]
    .flatMap(select => [...select.options].map(option => [select.dataset.param, option.value]));

  for (const [param, value] of [[], ...options]) {
    browser.closeAllWindows();
    await openTabs({ pinned: type === 'unpin', muted: type === 'unmute' });
    const before = JSON.stringify([browser.view(), await chrome.tabs.query({})]);

    const rule = await createRule(type, () => {
      if (!param) return;
      const select = document.querySelector(`#actionsContainer [data-param="${param}"]`);
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const actions = await run(rule);

    const context = `${type} ${param ?? 'by default'} ${value ?? ''}`;
    expect({ context, failed: actions.filter(action => !action.success) }).toEqual({ context, failed: [] });
    expect({ context, isChanged: JSON.stringify([browser.view(), await chrome.tabs.query({})]) !== before })
      .toEqual({ context, isChanged: true });
  }
});

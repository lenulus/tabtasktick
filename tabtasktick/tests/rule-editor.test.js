/**
 * Opening a rule in the editor and saving it changes nothing that the user has not changed.
 */

import { jest } from '@jest/globals';
import { closeRuleModal, openRuleModal, saveRule, setupRulesEventListeners } from '../dashboard/modules/views/rules.js';
import { getTrigger } from '../lib/scheduler.js';
import { matchesConditions, simplifyConditions } from '../services/selection/ruleConditions.js';

const EDITOR = `
  <div id="ruleModal" class="modal">
    <h3 id="ruleModalTitle"></h3>
    <input type="text" id="ruleName">
    <div id="conditionsContainer"></div>
    <div id="conditionPreview"></div>
    <div id="actionsContainer"></div>
    <fieldset id="ruleProtection"></fieldset>
    <fieldset id="tabLimit"></fieldset>
    <button id="addActionBtn"></button>
    <select id="triggerType">
      <option value="immediate"></option><option value="repeat"></option>
      <option value="once"></option><option value="manual"></option>
    </select>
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

let sent, settings;

beforeEach(() => {
  document.body.innerHTML = EDITOR;
  setupRulesEventListeners();
  sent = [];
  settings = { skipPinnedByDefault: true, keepGroupsByDefault: true };
  chrome.runtime.sendMessage = jest.fn(async message => {
    if (['getRules', 'getRuleResults'].includes(message.action)) return [];
    if (message.action === 'getSettings') return { settings };
    sent.push(JSON.parse(JSON.stringify(message)));
    return { success: true };
  });
  window.alert = jest.fn();
});

/** Opens a rule, makes the changes and saves it. Returns what was sent to the background */
async function edit(rule, change = () => {}) {
  openRuleModal({ id: 'r1', name: 'Rule', enabled: true, ...rule });
  change();
  await saveRule();
  expect(window.alert).not.toHaveBeenCalled();
  expect(sent).toHaveLength(1);
  return sent[0];
}

/** Changes a field of the editor like a user */
function choose(selector, value) {
  const field = document.querySelector(selector);
  field.value = value;
  field.dispatchEvent(new Event('change', { bubbles: true }));
}

const WHEN = { all: [{ subject: 'url', operator: 'contains', value: 'x' }] };
const THEN = [{ type: 'close' }];
const TRIGGER = { type: 'manual' };

test.each([
  ['a duration in minutes', { subject: 'age', operator: 'gt', value: '30m' }],
  ['a duration of 24 hours', { subject: 'age', operator: 'gt', value: '24h' }],
  ['quotation marks', { subject: 'title', operator: 'contains', value: 'say "hello" & <b>' }],
  ['NOT', { subject: 'pinned', operator: 'is', value: true, not: true }],
  ['a decimal number', { subject: 'domainCount', operator: 'gt', value: 2.5 }],
  ['a subject that the editor does not have', { subject: 'status', operator: 'eq', value: 'loading' }],
  ['an operator that the editor does not have', { subject: 'url', operator: 'in', value: ['a', 'b'] }],
  ['a duration in seconds', { subject: 'age', operator: 'gt', value: '90s' }]
])('a condition with %s stays the same if another one is changed', async (_, condition) => {
  const createWhen = value => ({ any: [{ subject: 'url', operator: 'contains', value }, condition, { none: [condition] }] });
  const { updates } = await edit({ when: createWhen('old'), then: THEN, trigger: TRIGGER }, () => choose('.value-input', 'new'));
  expect(updates.when).toEqual(createWhen('new'));
});

test.each([
  ['milliseconds', { subject: 'age', operator: 'gt', value: 1800000 }, { subject: 'age', operator: 'gt', value: '30m' }],
  ['decimals', { subject: 'age', operator: 'gt', value: '1.5h' }, { subject: 'age', operator: 'gt', value: '90m' }],
  ['other names', { subject: 'isPinned', operator: '==', value: 'true' }, { subject: 'pinned', operator: 'is', value: true }],
  ['a negation', { subject: 'group', operator: 'neq', value: true }, { subject: 'group', operator: 'is', value: false }]
])('a condition with %s means the same if another one is changed', async (_, condition, expected) => {
  const createWhen = (value, other) => ({ all: [{ subject: 'url', operator: 'contains', value }, other] });
  const { updates } = await edit({ when: createWhen('old', condition), then: THEN, trigger: TRIGGER }, () => choose('.value-input', 'new'));
  expect(updates.when).toEqual(createWhen('new', expected));
});

test('conditions and actions of the earliest versions are shown as if they were new', async () => {
  const { updates } = await edit(
    { conditions: { eq: ['tab.domain', 'a.test'] }, actions: { type: 'snooze', snoozeMinutes: 90 }, trigger: TRIGGER },
    () => {
      expect(document.querySelector('.value-input').value).toBe('a.test');
      expect(document.querySelector('.action-param-snooze-value').value).toBe('90');
      choose('.value-input', 'b.test');
    }
  );
  expect(updates).toEqual({ when: { all: [{ subject: 'domain', operator: 'eq', value: 'b.test' }] }, updatedAt: expect.any(Number) });
});

test('conditions that cannot be read are shown, and the rule is not saved with them', async () => {
  openRuleModal({ id: 'r1', name: 'Old', enabled: true, when: { eq: 'tab.domain' }, then: THEN, trigger: TRIGGER });
  expect(document.querySelector('.condition-fixed').textContent).toContain('tab.domain');

  await saveRule();
  expect(window.alert).toHaveBeenCalled();
  expect(sent).toEqual([]);
});

test('only what was changed is sent', async () => {
  const message = await edit({ when: WHEN, then: THEN, trigger: TRIGGER, description: 'Mine', flags: { includePinned: true } },
    () => { document.getElementById('ruleName').value = 'New name'; });
  expect(message).toEqual({
    action: 'updateRule',
    ruleId: 'r1',
    updates: { name: 'New name', updatedAt: expect.any(Number) }
  });
});

test.each([
  ['switched off', 'enabled', false, () => { document.getElementById('ruleEnabled').checked = false; }],
  ['given another condition', 'when', { any: WHEN.all }, () => choose('.junction-selector', 'any')],
  ['given another action', 'then', [{ type: 'pin' }, { type: 'mute' }], () => {
    document.getElementById('addActionBtn').click();
    document.getElementById('newActionType').value = 'mute';
    document.querySelector('.add-action-confirm').click();
  }],
  ['run at another time', 'trigger', { type: 'manual' }, () => choose('#triggerType', 'manual')]
])('a rule can be %s', async (_, field, value, change) => {
  const { updates } = await edit({ when: WHEN, then: [{ type: 'pin' }], trigger: { type: 'repeat', repeat_every: '1h' } }, change);
  expect(updates).toEqual({ [field]: value, updatedAt: expect.any(Number) });
});

test.each([
  ['with names and conditions of older versions', { when: { subject: 'isPinned', operator: '==', value: 'true' }, then: [{ action: 'group', by: 'category' }, { action: 'pin' }], trigger: { immediate: true } }],
  ['with a decimal duration', { when: { all: [{ subject: 'age', operator: 'gt', value: '1.5h' }] }, then: THEN, trigger: TRIGGER }]
])('a rule %s is left alone if nothing was changed', async (_, rule) => {
  expect((await edit(rule)).updates).toEqual({ updatedAt: expect.any(Number) });
});

test('conditions about sound say how they count', () => {
  const when = { all: [{ subject: 'time_playing', operator: 'gt', value: '1m' }] };
  openRuleModal({ id: 'r1', name: 'Rule', enabled: true, when, then: THEN, trigger: TRIGGER });
  const hint = document.querySelector('.condition-hint');
  expect(hint.textContent).toContain('do not count');
  expect(document.querySelector('.operator-select').selectedOptions[0].textContent).toBe('more than');
  expect(document.querySelector('.value-duration-unit').selectedOptions[0].textContent).toBe('minutes');

  choose('.subject-select', 'last_sound');
  expect(hint.textContent).toContain('from when it was opened');
  expect(document.querySelector('.operator-select').selectedOptions[0].textContent).toBe('more than');
  expect(document.querySelector('.value-duration-unit').selectedOptions[0].textContent).toBe('hours ago');
  choose('.subject-select', 'url');
  expect(hint.textContent).toBe('');
});

test('"Add Condition" adds one condition, however often the editor was opened', () => {
  for (let n = 0; n < 3; n++) {
    if (n > 0) closeRuleModal();
    openRuleModal({ id: 'r1', name: 'Rule', enabled: true, when: WHEN, then: THEN, trigger: TRIGGER });
  }
  document.querySelector('.add-condition').click();
  expect(document.querySelectorAll('.condition-row')).toHaveLength(2);
});

describe('the tab limit', () => {
  const LIMIT = { count: 20, scope: 'window', onlyAsNeeded: false };
  const setLimit = (selector, change) => {
    const field = document.querySelector(selector);
    Object.assign(field, change);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };

  test('is for all windows together and only as many tabs as needed, unless the user changes it', async () => {
    const { updates } = await edit({ when: WHEN, then: THEN, trigger: TRIGGER }, () => setLimit('#tabLimitOn', { checked: true }));
    expect(updates).toEqual({ tabLimit: { count: 100, scope: 'all', onlyAsNeeded: true }, updatedAt: expect.any(Number) });
  });

  test('is shown as it is stored, and stays if nothing was changed', async () => {
    const { updates } = await edit({ when: WHEN, then: THEN, trigger: TRIGGER, tabLimit: LIMIT }, () => {
      expect(document.getElementById('tabLimitOn').checked).toBe(true);
      expect(document.getElementById('tabLimitCount').value).toBe('20');
      expect(document.getElementById('tabLimitScope').value).toBe('window');
      expect(document.querySelector('input[value="every"]').checked).toBe(true);
    });
    expect(updates).toEqual({ updatedAt: expect.any(Number) });
  });

  test('can be removed', async () => {
    const { updates } = await edit({ when: WHEN, then: THEN, trigger: TRIGGER, tabLimit: LIMIT }, () => setLimit('#tabLimitOn', { checked: false }));
    expect(updates).toEqual({ tabLimit: null, updatedAt: expect.any(Number) });
  });

  test.each(['', '0', '-3', '2.5'])('is not saved with "%s" as number of tabs', async value => {
    openRuleModal({ id: 'r1', name: 'Rule', enabled: true, when: WHEN, then: THEN, trigger: TRIGGER, tabLimit: LIMIT });
    setLimit('#tabLimitCount', { value });
    await saveRule();
    expect(window.alert).toHaveBeenCalledWith(expect.stringMatching(/number of tabs|limit_enterCount/i));
    expect(sent.filter(({ action }) => action === 'updateRule')).toEqual([]);
  });

  test.each(['all', 'any', 'none'])('makes a rule possible that has no conditions (under "%s")', async junction => {
    const { updates } = await edit({ when: { [junction]: WHEN.all }, then: THEN, trigger: TRIGGER, tabLimit: LIMIT }, () => {
      document.querySelector('.remove-condition').click();
      expect(document.querySelectorAll('.condition-row')).toHaveLength(0);
    });
    expect(updates).toEqual({ when: { all: [] }, updatedAt: expect.any(Number) });
  });

  test('has to stay for a rule that has no conditions', async () => {
    openRuleModal({ id: 'r1', name: 'Rule', enabled: true, when: { all: [] }, then: THEN, trigger: TRIGGER, tabLimit: LIMIT });
    expect(document.querySelectorAll('.condition-row')).toHaveLength(0);
    setLimit('#tabLimitOn', { checked: false });
    await saveRule();
    expect(window.alert).toHaveBeenCalled();
    expect(sent.filter(({ action }) => action === 'updateRule')).toEqual([]);
  });
});

describe('the protection', () => {
  const option = flag => document.querySelector(`[data-flag="${flag}"]`);
  const checkbox = flag => option(flag).querySelector('input');
  const isShown = () => ['skipPinned', 'keepGroups'].map(flag => checkbox(flag).checked);
  const addAction = type => {
    document.getElementById('addActionBtn').click();
    document.getElementById('newActionType').value = type;
    document.querySelector('.add-action-confirm').click();
  };

  test.each([
    [{ skipPinnedByDefault: true, keepGroupsByDefault: true }, [true, true]],
    [{ skipPinnedByDefault: false, keepGroupsByDefault: true }, [false, true]],
    [{ skipPinnedByDefault: true, keepGroupsByDefault: false }, [true, false]]
  ])('of a new rule is as the settings say: %j', async (current, expected) => {
    settings = current;
    await openRuleModal({ name: 'New', enabled: true, when: WHEN, then: THEN });
    expect(isShown()).toEqual(expected);
    await saveRule();
    expect(sent[0].rule.flags).toEqual({ skipPinned: expected[0], keepGroups: expected[1] });
  });

  test('of a stored rule is its own, whatever the settings say', async () => {
    const message = await edit({ when: WHEN, then: THEN, trigger: TRIGGER, flags: { skipPinned: false, keepGroups: false } },
      () => expect(isShown()).toEqual([false, false]));
    expect(message.updates).not.toHaveProperty('flags');
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalledWith({ action: 'getSettings' });
  });

  test('can be changed, and other flags stay', async () => {
    const { updates } = await edit({ when: WHEN, then: THEN, trigger: TRIGGER, flags: { skipPinned: true, keepGroups: true, log: true } },
      () => checkbox('skipPinned').click());
    expect(updates).toEqual({ flags: { skipPinned: false, keepGroups: true, log: true }, updatedAt: expect.any(Number) });
  });

  test('is only offered for groups if the rule groups tabs', () => {
    openRuleModal({ id: 'r1', name: 'Rule', enabled: true, when: WHEN, then: [{ type: 'pin' }], trigger: TRIGGER, flags: { skipPinned: true, keepGroups: true } });
    expect(option('keepGroups').hidden).toBe(true);
    addAction('group');
    expect(option('keepGroups').hidden).toBe(false);
    expect(checkbox('keepGroups').disabled).toBe(false);
    document.querySelectorAll('.remove-action')[1].click();
    expect(option('keepGroups').hidden).toBe(true);
  });

  test.each([
    ['skipPinned', { all: [{ subject: 'pinned', operator: 'is', value: false }] }, 'close', /condition about pinned tabs/],
    ['skipPinned', WHEN, 'unpin', /unpins tabs/],
    ['skipPinned', WHEN, 'group', /cannot be in a group/],
    ['keepGroups', { all: [{ subject: 'group', operator: 'is', value: true }] }, 'group', /condition about groups/]
  ])('%s says why it makes no difference: %j, %s', async (flag, when, type, reason) => {
    const { updates } = await edit({ when, then: [{ type }], trigger: TRIGGER, flags: { skipPinned: true, keepGroups: true } }, () => {
      expect(checkbox(flag)).toMatchObject({ disabled: true, indeterminate: true });
      expect(option(flag).textContent).toMatch(reason);
    });
    expect(updates).not.toHaveProperty('flags');
  });
});

test('a new rule is added without touching the others', async () => {
  await openRuleModal({ name: 'From a template', enabled: true, when: WHEN, then: THEN, trigger: TRIGGER });
  await saveRule();
  expect(sent).toMatchObject([{ action: 'addRule', rule: { name: 'From a template', when: WHEN } }]);
  expect(sent[0].rule).not.toHaveProperty('id');
});

test('the editor stays open if saving fails', async () => {
  chrome.runtime.sendMessage = jest.fn(async () => ({ success: false, error: 'Rule not found' }));
  jest.spyOn(console, 'error').mockImplementation(() => {});
  openRuleModal({ id: 'gone', name: 'Rule', enabled: true, when: WHEN, then: THEN, trigger: TRIGGER });
  await saveRule();
  expect(document.getElementById('ruleModal').classList).toContain('show');
  expect(document.body.textContent).toContain('Rule not found');
  console.error.mockRestore();
});

describe('when a rule runs', () => {
  test.each([
    ['immediate', { type: 'immediate', debounce: false, debounceDuration: 5 }],
    ['immediate', { immediate: true }],
    ['repeat', { type: 'repeat', repeat_every: '24h' }],
    ['repeat', { repeat_every: '90s' }],
    ['once', { type: 'once', once_at: '2020-01-02T03:04:05.678Z' }],
    ['once', { once: '2030-01-02T03:04:05.678Z' }],
    ['manual', { on_action: true }]
  ])('%s: %j stays the same', async (type, trigger) => {
    const { updates } = await edit({ when: WHEN, then: THEN, trigger },
      () => expect(document.getElementById('triggerType').value).toBe(type));
    expect(updates).not.toHaveProperty('trigger');
    expect(getTrigger({ trigger }).type).toBe(type);
  });

  test('a change is saved', async () => {
    const { updates } = await edit({ when: WHEN, then: THEN, trigger: { repeat_every: '30m' } }, () => {
      document.getElementById('repeatInterval').value = '1.5';
      document.getElementById('repeatUnit').value = 'h';
    });
    expect(updates.trigger).toEqual({ type: 'repeat', repeat_every: '1.5h' });
  });

  test.each([['repeat', '#repeatInterval'], ['once', '#onceAt']])('%s needs a time', async (type, field) => {
    openRuleModal({
      id: 'r1', name: 'Rule', enabled: true, when: WHEN, then: THEN,
      trigger: type === 'repeat' ? { repeat_every: '1h' } : { once_at: '2030-01-01T00:00:00Z' }
    });
    document.querySelector(field).value = '';
    await saveRule();
    expect(window.alert).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
  });
});

test('actions of older rules are shown, and saved under their current names if one is changed', async () => {
  const { updates } = await edit({ when: WHEN, then: [{ action: 'group', by: 'category' }, { action: 'pin' }], trigger: TRIGGER },
    () => {
      expect(document.querySelector('[data-param="group_by"]').value).toBe('category');
      choose('[data-param="group_by"]', 'domain');
    });
  expect(updates.then).toEqual([{ type: 'pin' }, { type: 'group', group_by: 'domain' }]);
});

test('simplifying conditions does not change which tabs match', () => {
  const tabs = [
    { id: 1, url: 'https://a.test/', pinned: true, groupId: 5, title: 'A' },
    { id: 2, url: 'https://b.test/', pinned: false, groupId: -1, title: 'B' },
    { id: 3, url: '', pinned: false, groupId: -1, title: '' }
  ];
  const context = { duplicates: new Set(), domainCounts: new Map(), windows: [] };
  const a = { subject: 'title', operator: 'equals', value: 'A' };
  const pinned = { subject: 'isPinned', operator: 'is_not', value: 'true' };
  for (const conditions of [
    a, pinned, [a, pinned], { not: true, any: [a, pinned] }, { all: [a], none: [pinned] },
    { any: [{ not: true, all: [] }, { none: [a] }] }, { none: [] }, { all: 'broken' }, { not: true, ...a }
  ]) {
    const ids = node => tabs.filter(tab => matchesConditions(tab, node, context)).map(tab => tab.id);
    expect({ conditions, ids: ids(simplifyConditions(conditions)) }).toEqual({ conditions, ids: ids(conditions) });
  }
});

test('the unit of a snooze action stays the same if its number is changed', async () => {
  const { updates } = await edit({ when: WHEN, then: [{ type: 'snooze', until: '3d' }], trigger: TRIGGER },
    () => {
      expect(document.querySelector('.action-param-snooze-value').value).toBe('3');
      choose('.action-param-snooze-value', '4');
    });
  expect(updates.then).toEqual([{ type: 'snooze', for: '4d' }]);
});

describe('snoozing until the weekend needs no number', () => {
  const number = () => document.querySelector('.action-param-snooze-value');

  test('it can be chosen in place of a duration', async () => {
    const { updates } = await edit({ when: WHEN, then: [{ type: 'snooze', for: '3d' }], trigger: TRIGGER }, () => {
      choose('.action-param-snooze-unit', 'weekend');
      expect(number().hidden).toBe(true);
    });
    expect(updates.then).toEqual([{ type: 'snooze', until: 'weekend' }]);
  });

  test('and be replaced by a duration again', async () => {
    const { updates } = await edit({ when: WHEN, then: [{ type: 'snooze', until: 'weekend' }], trigger: TRIGGER }, () => {
      expect(number().hidden).toBe(true);
      choose('.action-param-snooze-unit', 'h');
      expect(number().hidden).toBe(false);
      choose('.action-param-snooze-value', '5');
    });
    expect(updates.then).toEqual([{ type: 'snooze', for: '5h' }]);
  });
});

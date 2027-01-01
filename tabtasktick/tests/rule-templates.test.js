/**
 * The rule templates, and snoozing until the weekend, which one of them does.
 */

import { getRuleTemplates } from '../services/utils/ruleTemplates.js';
import { findConditionProblem, isGroup } from '../services/selection/ruleConditions.js';
import { getSnoozeEnd, normalizeAction, validateActionList } from '../lib/action-validator.js';
import { getTrigger } from '../lib/scheduler.js';
import { getNextWeekend, parseDuration } from '../lib/utils/time.js';

/** All conditions in a group and the groups in it */
const listConditions = group => Object.values(group).flat().flatMap(item => isGroup(item) ? listConditions(item) : [item]);

describe.each(getRuleTemplates().map(template => [template.id, template]))('template %s', (id, template) => {
  test('has a name, a description, and no part that the editor would refuse', () => {
    expect(template.name).toMatch(/\w/);
    expect(template.description).toMatch(/\w/);
    expect(template.enabled).toBe(false);

    const conditions = listConditions(template.when);
    expect(conditions.map(findConditionProblem).filter(Boolean)).toEqual([]);
    if (conditions.length === 0) expect(template.tabLimit).toBeDefined(); // Only a rule with a limit can do without conditions
    expect(validateActionList(template.then.map(normalizeAction))).toMatchObject({ valid: true });

    const trigger = getTrigger(template);
    if (trigger.type === 'repeat') expect(parseDuration(template.trigger.repeat_every)).toBeGreaterThan(0);
    else expect(trigger.type).toBe('immediate');
  });
});

test('installed templates are recognized by their IDs, which must not change', () => {
  expect(getRuleTemplates().map(({ id }) => id).sort()).toEqual([
    'close_ai_chats', 'close_media', 'close_meetings', 'close_unused', 'group_ai_chats', 'limit_tabs', 'sample_1', 'sample_2', 'sample_3', 'sample_4', 'sample_5',
    'sample_6', 'sample_7', 'sample_8', 'snooze_articles', 'suspend_unused'
  ]);
});

test('the tab limit is in the name and in the rule', () => {
  const template = getRuleTemplates({ tabLimit: 60 }).find(({ id }) => id === 'limit_tabs');
  expect(template.name).toBe('Keep at most 60 tabs');
  expect(template.tabLimit.count).toBe(60);
});

describe('until the weekend', () => {
  const at = (day, hours, minutes = 0) => new Date(2030, 0, day, hours, minutes).getTime(); // 2030-01-05 is a Saturday

  test.each([
    ['Tuesday', at(1, 15), at(5, 9)],
    ['Friday night', at(4, 23, 59), at(5, 9)],
    ['early on Saturday', at(5, 8, 59), at(5, 9)],
    ['Saturday at 9', at(5, 9), at(12, 9)],
    ['Sunday', at(6, 12), at(12, 9)]
  ])('from %s', (_, now, expected) => {
    expect(getNextWeekend(now)).toBe(expected);
    expect(getSnoozeEnd({ action: 'snooze', until: 'weekend' }, now)).toBe(expected);
  });

  test('durations still work, also in the field where older versions saved them', () => {
    expect(getSnoozeEnd({ action: 'snooze', for: '2h' }, 1000)).toBe(1000 + 2 * 60 * 60 * 1000);
    expect(getSnoozeEnd({ action: 'snooze', until: '1d' }, 1000)).toBe(1000 + 24 * 60 * 60 * 1000);
    expect(getSnoozeEnd({ action: 'snooze', for: 'soon' }, 1000)).toBeNull();
  });
});

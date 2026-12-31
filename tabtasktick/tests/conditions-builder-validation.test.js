/**
 * @jest-environment jsdom
 *
 * The rule editor only offers conditions that the rules engine understands, and it refuses to
 * save conditions that could never be checked.
 */

import { ConditionsBuilder } from '../lib/conditions-builder.js';
import { CONDITION_SUBJECTS, findConditionProblem } from '../services/selection/ruleConditions.js';
import { describeConditions, getCategoryLabel } from '../services/utils/conditionFormatter.js';
import { DOMAIN_CATEGORIES } from '../lib/domain-categories.js';

let container;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(() => container.remove());

const validate = conditions => new ConditionsBuilder(container, conditions).validate();

const SAMPLE_VALUES = {
  string: 'x', number: 0, duration: '1h', boolean: false, category: ['news'], origin: 'link', meeting: 'app'
};

test('every subject and operator in the editor is known to the engine', () => {
  const builder = new ConditionsBuilder(container);
  expect(builder.subjects.map(s => s.value).sort()).toEqual(Object.keys(CONDITION_SUBJECTS).sort());

  for (const subject of builder.subjects) {
    for (const operator of builder.getOperatorsForType(subject.type)) {
      const condition = { subject: subject.value, operator: operator.value, value: SAMPLE_VALUES[subject.type] };
      expect({ condition, problem: findConditionProblem(condition) }).toEqual({ condition, problem: null });
    }
  }
});

test('the blank condition of a new rule is rejected', () => {
  expect(validate({ all: [] })).toMatchObject({ valid: false, problem: 'value', condition: { subject: 'url' } });
});

test.each([
  ['blank text', { subject: 'title', operator: 'notContains', value: '  ' }, 'value'],
  ['no category', { subject: 'category', operator: 'nin', value: [] }, 'value'],
  ['blank number', { subject: 'domainCount', operator: 'gte', value: null }, 'value'],
  ['invalid regex', { subject: 'url', operator: 'regex', value: '(' }, 'regex']
])('%s is rejected, also with NOT and in a nested group', (name, condition, problem) => {
  const ok = { subject: 'url', operator: 'contains', value: 'x' };
  expect(validate({ all: [condition] })).toMatchObject({ valid: false, problem });
  expect(validate({ all: [ok, { ...condition, not: true }] })).toMatchObject({ valid: false, problem });
  expect(validate({ all: [ok, { none: [condition] }] })).toMatchObject({ valid: false, problem });
});

test('a number starts out blank when its subject is selected, and 0 can be entered', () => {
  const builder = new ConditionsBuilder(container);
  const select = container.querySelector('.subject-select');
  select.value = 'index';
  select.dispatchEvent(new Event('change', { bubbles: true }));

  expect(container.querySelector('.value-number').value).toBe('');
  expect(builder.validate()).toMatchObject({ valid: false, problem: 'value' });

  container.querySelector('.value-number').value = '0';
  expect(builder.validate()).toEqual({ valid: true });
  expect(builder.getConditions()).toEqual({ all: [{ subject: 'index', operator: 'eq', value: 0 }] });
});

test('complete conditions are accepted', () => {
  expect(validate({
    any: [
      { subject: 'url', operator: 'regex', value: '^https://(www\\.)?example' },
      { subject: 'category', operator: 'in', value: ['news'], not: true },
      { none: [{ subject: 'age', operator: 'gt', value: '2d' }] }
    ]
  })).toEqual({ valid: true });
});

test('the rule list shows NOT', () => {
  const condition = { subject: 'url', operator: 'contains', value: '/keep' };
  expect(describeConditions({ all: [condition] })).not.toContain('NOT');
  expect(describeConditions({ all: [{ ...condition, not: true }] })).toContain('NOT (URL contains /keep)');
});

test('all texts are in the language of the user', () => {
  const getMessage = chrome.i18n.getMessage;
  chrome.i18n.getMessage = key => `«${key}»`;
  try {
    const conditions = { all: [{ none: [{ subject: 'status', operator: 'eq', value: 'loading' }, { subject: 'url', operator: 'contains', value: 'x' }] }] };
    const builder = new ConditionsBuilder(container, conditions);
    for (const { value } of builder.subjects) {
      const select = container.querySelector('.subject-select');
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));

      const texts = [...container.querySelectorAll('option, span, button, code, [title], [placeholder]')].flatMap(element => [
        element.children.length === 0 ? element.textContent.trim() : '', element.title, element.placeholder ?? ''
      ]);
      const untranslated = texts.filter(text => text !== '' && text !== '×' && !/^«.*»$/.test(text));
      expect({ value, untranslated }).toEqual({ value, untranslated: [] });
    }
  } finally {
    chrome.i18n.getMessage = getMessage;
  }
  expect(Object.keys(DOMAIN_CATEGORIES).map(getCategoryLabel)).toEqual(Object.values(DOMAIN_CATEGORIES).map(({ name }) => name));
});

test('the preview says the same as the list of rules', () => {
  document.body.insertAdjacentHTML('beforeend', '<div id="preview"></div>');
  const conditions = { any: [{ subject: 'category', operator: 'in', value: ['news'] }, { none: [{ subject: 'age', operator: 'gt', value: '2d' }] }] };
  new ConditionsBuilder(container, conditions, { previewSelector: '#preview' });
  expect(document.getElementById('preview').textContent).toBe('ANY of: Category in News & Media, (NONE of: Tab Age older than 2d)');
});

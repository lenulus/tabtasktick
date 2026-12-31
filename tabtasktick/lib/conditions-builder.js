// Advanced Conditions Builder for Rules Engine 2.0
// Provides a visual interface for building complex logical conditions

import { DOMAIN_CATEGORIES } from './domain-categories.js';
import { CONDITION_SUBJECTS, findConditionProblem, isGroup, simplifyConditions } from '../services/selection/ruleConditions.js';
import { parseDuration, splitDuration } from './utils/time.js';
import {
  describeCondition, describeConditions, getCategoryLabel, getJunctionLabel, getMeetingPageKinds, getOperatorLabel, getOrigins,
  getSubjectHint, getSubjectLabel, isTimeAgo
} from '../services/utils/conditionFormatter.js';
import { escapeHtml } from '../services/utils/html.js';
import { t } from '../services/utils/i18n.js';

export class ConditionsBuilder {
  constructor(container, initialConditions = { all: [] }, options = {}) {
    this.container = typeof container === 'string'
      ? document.querySelector(container)
      : container;

    this.conditions = this.normalizeConditions(initialConditions);
    this.options = {
      maxDepth: 5,
      previewSelector: null,
      onChange: null,
      describe: describeConditions, // For the preview
      canBeEmpty: () => false, // Whether a rule can do without conditions. Otherwise there is always one to fill in
      ...options
    };

    this.subjects = this.getAvailableSubjects();
    this.listenersAttached = false;
    this.init();
  }

  normalizeConditions(conditions) {
    if (!conditions || typeof conditions !== 'object') {
      return { all: [] };
    }

    const simplified = simplifyConditions(conditions);
    return isGroup(simplified) ? simplified : { all: [simplified] };
  }

  getAvailableSubjects() {
    return Object.entries(CONDITION_SUBJECTS).map(([value, { type }]) => ({ value, type, label: getSubjectLabel(value) }));
  }

  getOperatorsFor({ value: subject, type }) {
    const operators = {
      string: ['eq', 'neq', 'contains', 'notContains', 'startsWith', 'endsWith', 'regex'],
      number: ['eq', 'neq', 'gt', 'lt', 'gte', 'lte'],
      duration: ['gt', 'lt', 'gte', 'lte'],
      boolean: ['is'],
      category: ['in', 'nin'],
      origin: ['eq', 'neq'],
      meeting: ['eq', 'neq']
    };
    return (operators[type] || operators.string).map(value => ({ value, label: getOperatorLabel(value, subject) }));
  }

  init() {
    if (!this.container) {
      console.error('ConditionsBuilder: No container element provided');
      return;
    }
    
    this.render();
    this.attachEventListeners();
    this.updatePreview();
  }

  render() {
    this.container.innerHTML = '';
    this.container.className = 'conditions-builder';
    
    const rootGroup = this.renderGroup(this.conditions, 0);
    this.container.appendChild(rootGroup);
  }

  renderGroup(conditions, depth) {
    const junction = Object.keys(conditions)[0];
    const items = conditions[junction] || [];
    
    const group = document.createElement('div');
    group.className = 'condition-group';
    group.dataset.depth = depth;
    
    // Prevent too deep nesting
    const canAddGroup = depth < this.options.maxDepth - 1;
    
    group.innerHTML = `
      <div class="group-header">
        <select class="junction-selector" ${depth === 0 ? 'data-root="true"' : ''}>
          <option value="all" ${junction === 'all' ? 'selected' : ''}>${escapeHtml(getJunctionLabel('all'))}</option>
          <option value="any" ${junction === 'any' ? 'selected' : ''}>${escapeHtml(getJunctionLabel('any'))}</option>
          <option value="none" ${junction === 'none' ? 'selected' : ''}>${escapeHtml(getJunctionLabel('none'))}</option>
        </select>
        <span class="group-description">${escapeHtml(t('dashboard_rules_builder_ofConditions'))}</span>
        ${depth > 0 ? `<button class="btn-icon remove-group" title="${escapeHtml(t('dashboard_rules_builder_removeGroup'))}">×</button>` : ''}
      </div>
      <div class="group-conditions"></div>
      <div class="group-actions">
        <button class="btn btn-sm add-condition">${escapeHtml(t('dashboard_rules_builder_addCondition'))}</button>
        ${canAddGroup ? `<button class="btn btn-sm add-group">${escapeHtml(t('dashboard_rules_builder_addGroup'))}</button>` : ''}
      </div>
    `;
    
    const conditionsContainer = group.querySelector('.group-conditions');
    
    items.forEach(item => {
      if (!isGroup(item)) {
        conditionsContainer.appendChild(this.createConditionRow(item));
      } else {
        // Nested group
        conditionsContainer.appendChild(this.renderGroup(item, depth + 1));
      }
    });
    
    // If empty, add a default condition
    if (items.length === 0 && !this.canStayEmpty(depth)) {
      conditionsContainer.appendChild(this.createConditionRow({
        subject: 'url',
        operator: 'contains',
        value: ''
      }));
    }
    
    return group;
  }

  /** Groups within others are never empty */
  canStayEmpty(depth) {
    return depth === 0 && this.options.canBeEmpty();
  }

  /**
   * Whether the fields of a row can show a condition as it is. Rules that were imported can have
   * others, such as `status eq loading`.
   */
  canEdit(condition) {
    const type = this.subjects.find(s => s.value === condition?.subject)?.type;
    if (!type || !this.getOperatorsFor({ value: condition.subject, type }).some(op => op.value === condition.operator)) return false;

    const { value } = condition;
    if (value === undefined || value === null || value === '') return true;
    if (type === 'boolean') return typeof value === 'boolean';
    if (type === 'duration') {
      const fields = splitDuration(value);
      return fields !== null && parseDuration(`${fields.value}${fields.unit}`) === parseDuration(value);
    }
    if (type === 'origin') return getOrigins().some(origin => origin.value === value);
    if (type === 'meeting') return getMeetingPageKinds().some(kind => kind.value === value);
    if (type === 'category') return [value].flat().every(category => Object.hasOwn(DOMAIN_CATEGORIES, category));
    return ['string', 'number'].includes(typeof value);
  }

  /** A condition that can be kept or removed, but not changed */
  createFixedRow(condition) {
    const row = document.createElement('div');
    row.className = 'condition-row';
    row.fixedCondition = condition;
    row.innerHTML = `
      <code class="condition-fixed" title="${escapeHtml(t('dashboard_rules_builder_fixed'))}">${escapeHtml(getFixedText(condition))}</code>
      <button class="btn-icon remove-condition" title="${escapeHtml(t('dashboard_rules_builder_removeCondition'))}">×</button>
    `;
    return row;
  }

  createConditionRow(condition) {
    if (!this.canEdit(condition)) return this.createFixedRow(condition);

    const row = document.createElement('div');
    row.className = 'condition-row';
    
    const subject = this.subjects.find(s => s.value === condition.subject) || this.subjects[0];
    const operators = this.getOperatorsFor(subject);
    
    row.innerHTML = `
      <label class="not-toggle" title="${escapeHtml(t('dashboard_rules_builder_notTitle'))}">
        <input type="checkbox" class="not-checkbox" ${condition.not ? 'checked' : ''}>
        <span>${escapeHtml(t('dashboard_rules_builder_not'))}</span>
      </label>
      <select class="subject-select" title="${escapeHtml(t('dashboard_rules_builder_subject'))}">
        ${this.subjects.map(s => 
    `<option value="${escapeHtml(s.value)}" ${s.value === condition.subject ? 'selected' : ''}>${escapeHtml(s.label)}</option>`
  ).join('')}
      </select>
      <select class="operator-select" title="${escapeHtml(t('dashboard_rules_builder_operator'))}">
        ${operators.map(op => 
    `<option value="${escapeHtml(op.value)}" ${op.value === condition.operator ? 'selected' : ''}>${escapeHtml(op.label)}</option>`
  ).join('')}
      </select>
      <div class="value-input-container">
        ${this.createValueInput(subject, condition.value)}
      </div>
      <button class="btn-icon remove-condition" title="${escapeHtml(t('dashboard_rules_builder_removeCondition'))}">×</button>
      <p class="condition-hint">${escapeHtml(getSubjectHint(subject.value))}</p>
    `;
    
    return row;
  }

  createValueInput({ value: subject, type }, value) {
    switch (type) {
    case 'boolean':
      return `
          <select class="value-input value-boolean">
            <option value="true" ${value === true ? 'selected' : ''}>${escapeHtml(t('dashboard_rules_valueYes'))}</option>
            <option value="false" ${value === false || value === undefined ? 'selected' : ''}>${escapeHtml(t('dashboard_rules_valueNo'))}</option>
          </select>
        `;
      
    case 'duration':
      const duration = this.parseDuration(value);
      const units = isTimeAgo(subject) ? {
        m: t('dashboard_rules_builder_minutesAgo'), h: t('dashboard_rules_builder_hoursAgo'), d: t('dashboard_rules_builder_daysAgo')
      } : {
        m: t('dashboard_rules_builder_minutes'), h: t('dashboard_rules_builder_hours'), d: t('dashboard_rules_builder_days')
      };
      return `
          <div class="duration-input">
            <input type="number" class="value-input value-duration-number" value="${escapeHtml(duration.value)}" min="1">
            <select class="value-duration-unit">
              ${Object.entries(units).map(([unit, label]) => (
    `<option value="${escapeHtml(unit)}" ${unit === duration.unit ? 'selected' : ''}>${escapeHtml(label)}</option>`
  )).join('')}
            </select>
          </div>
        `;
      
    case 'category':
      const categories = [value ?? []].flat();
      // Generate options dynamically from DOMAIN_CATEGORIES
      const categoryOptions = Object.keys(DOMAIN_CATEGORIES)
        .map(key => ({ key, label: getCategoryLabel(key) }))
        .sort((a, b) => a.label.localeCompare(b.label))
        .map(({ key, label }) => (
          `<option value="${escapeHtml(key)}" ${categories.includes(key) ? 'selected' : ''}>${escapeHtml(label)}</option>`
        ))
        .join('\n            ');

      return `
          <select class="value-input value-category" multiple size="8">
            ${categoryOptions}
          </select>
        `;
      
    case 'origin':
    case 'meeting':
      const choices = type === 'origin' ? getOrigins() : getMeetingPageKinds();
      return `
          <select class="value-input value-choice">
            ${choices.map(choice => (
    `<option value="${escapeHtml(choice.value)}" ${value === choice.value ? 'selected' : ''}>${escapeHtml(choice.label)}</option>`
  )).join('')}
          </select>
        `;
      
    case 'number':
      return `<input type="number" class="value-input value-number" value="${escapeHtml(value ?? '')}" min="0">`;
      
    default: // string
      return `<input type="text" class="value-input value-string" value="${escapeHtml(value || '')}" placeholder="${escapeHtml(t('dashboard_rules_builder_value'))}">`;
    }
  }

  parseDuration(value) {
    return splitDuration(value) || { value: 1, unit: 'h' };
  }

  formatDuration(value, unit) {
    return `${value}${unit}`;
  }

  attachEventListeners() {
    // Remove any existing listeners first
    this.removeEventListeners();
    
    // Create bound event handlers so we can remove them later
    this.clickHandler = (e) => {
      if (e.target.classList.contains('add-condition')) {
        this.handleAddCondition(e.target);
      } else if (e.target.classList.contains('add-group')) {
        this.handleAddGroup(e.target);
      } else if (e.target.classList.contains('remove-condition')) {
        this.handleRemoveCondition(e.target);
      } else if (e.target.classList.contains('remove-group')) {
        this.handleRemoveGroup(e.target);
      }
    };

    this.changeHandler = (e) => {
      if (e.target.classList.contains('subject-select')) {
        this.handleSubjectChange(e.target);
      }

      this.updatePreview();
      this.triggerChange();
    };

    this.inputHandler = (e) => {
      if (e.target.classList.contains('value-input')) {
        this.updatePreview();
        this.triggerChange();
      }
    };
    
    // Attach the event listeners
    this.container.addEventListener('click', this.clickHandler);
    this.container.addEventListener('change', this.changeHandler);
    this.container.addEventListener('input', this.inputHandler);
    
    this.listenersAttached = true;
  }
  
  removeEventListeners() {
    if (!this.listenersAttached) return;
    
    // Remove event listeners using the stored references
    if (this.clickHandler) {
      this.container.removeEventListener('click', this.clickHandler);
    }
    if (this.changeHandler) {
      this.container.removeEventListener('change', this.changeHandler);
    }
    if (this.inputHandler) {
      this.container.removeEventListener('input', this.inputHandler);
    }
    
    this.listenersAttached = false;
  }

  handleAddCondition(button) {
    const group = button.closest('.condition-group');
    const conditionsContainer = group.querySelector('.group-conditions');
    
    const newCondition = this.createConditionRow({
      subject: 'url',
      operator: 'contains',
      value: ''
    });
    
    conditionsContainer.appendChild(newCondition);
    
    // Focus the value input
    const input = newCondition.querySelector('.value-input');
    if (input) input.focus();
    
    this.updatePreview();
    this.triggerChange();
  }

  handleAddGroup(button) {
    const group = button.closest('.condition-group');
    const depth = parseInt(group.dataset.depth);
    const conditionsContainer = group.querySelector('.group-conditions');
    
    const newGroup = this.renderGroup({ all: [] }, depth + 1);
    conditionsContainer.appendChild(newGroup);
    
    this.updatePreview();
    this.triggerChange();
  }

  handleRemoveCondition(button) {
    const row = button.closest('.condition-row');
    const container = row.parentElement;

    row.remove();

    // If this was the last condition in a group, add a default one
    const depth = Number(container.closest('.condition-group').dataset.depth);
    if (container.children.length === 0 && !this.canStayEmpty(depth)) {
      container.appendChild(this.createConditionRow({
        subject: 'url',
        operator: 'contains',
        value: ''
      }));
    }

    this.updatePreview();
    this.triggerChange();
  }

  handleRemoveGroup(button) {
    const group = button.closest('.condition-group');
    group.remove();
    
    this.updatePreview();
    this.triggerChange();
  }

  handleSubjectChange(select) {
    const row = select.closest('.condition-row');
    const subject = this.subjects.find(s => s.value === select.value);
    const operators = this.getOperatorsFor(subject);
    
    // Update operators
    const operatorSelect = row.querySelector('.operator-select');
    operatorSelect.innerHTML = operators.map(op => 
      `<option value="${escapeHtml(op.value)}">${escapeHtml(op.label)}</option>`
    ).join('');
    
    // Update value input
    const valueContainer = row.querySelector('.value-input-container');
    valueContainer.innerHTML = this.createValueInput(subject, null);
    row.querySelector('.condition-hint').textContent = getSubjectHint(select.value);
    
    this.updatePreview();
    this.triggerChange();
  }

  getConditions() {
    const rootGroup = this.container.querySelector('.condition-group[data-depth="0"]');
    return this.parseGroup(rootGroup);
  }

  parseGroup(groupElement) {
    const junction = groupElement.querySelector('.junction-selector').value;
    const conditions = [];
    
    const conditionsContainer = groupElement.querySelector('.group-conditions');
    for (const child of conditionsContainer.children) {
      if (child.classList.contains('condition-row')) {
        const condition = child.fixedCondition ?? this.parseCondition(child);
        if (condition) conditions.push(condition);
      } else if (child.classList.contains('condition-group')) {
        const nestedGroup = this.parseGroup(child);
        if (Object.values(nestedGroup)[0].length > 0) {
          conditions.push(nestedGroup);
        }
      }
    }
    
    return { [junction]: conditions };
  }

  parseCondition(rowElement) {
    const notChecked = rowElement.querySelector('.not-checkbox').checked;
    const subject = rowElement.querySelector('.subject-select').value;
    const operator = rowElement.querySelector('.operator-select').value;
    
    // Skip if essential fields are missing
    if (!subject || !operator) {
      console.warn('Incomplete condition row - missing subject or operator');
      return null;
    }
    
    const subjectConfig = this.subjects.find(s => s.value === subject);
    if (!subjectConfig) {
      console.warn('Unknown subject:', subject);
      return null;
    }
    
    const value = this.parseValue(rowElement, subjectConfig.type);
    
    const condition = { subject, operator, value };
    if (notChecked) condition.not = true;
    
    return condition;
  }

  parseValue(rowElement, type) {
    switch (type) {
    case 'boolean':
      return rowElement.querySelector('.value-boolean').value === 'true';
      
    case 'duration':
      const num = rowElement.querySelector('.value-duration-number').value;
      const unit = rowElement.querySelector('.value-duration-unit').value;
      return this.formatDuration(num, unit);
      
    case 'category':
      const select = rowElement.querySelector('.value-category');
      return Array.from(select.selectedOptions).map(opt => opt.value);
      
    case 'number':
      const number = rowElement.querySelector('.value-number').valueAsNumber;
      return Number.isNaN(number) ? null : number;
      
    default:
      return rowElement.querySelector('.value-input').value;
    }
  }

  updatePreview() {
    if (!this.options.previewSelector) return;
    
    const previewElement = document.querySelector(this.options.previewSelector);
    if (!previewElement) return;
    
    previewElement.textContent = this.options.describe(this.getConditions());
  }

  triggerChange() {
    if (this.options.onChange) {
      const conditions = this.getConditions();
      this.options.onChange(conditions);
    }
  }

  setConditions(conditions) {
    this.conditions = this.normalizeConditions(conditions);
    this.render();
    this.attachEventListeners();
    this.updatePreview();
  }

  /**
   * Checks whether the conditions can be saved.
   * @returns {{valid: boolean, problem?: string, condition?: object}} `problem` is 'empty' for a
   *   group without conditions, or the answer of findConditionProblem for `condition`
   */
  validate() {
    return this.validateConditions(this.getConditions());
  }

  validateConditions(conditions) {
    const junction = Object.keys(conditions)[0];
    const items = conditions[junction];
    
    if (items.length === 0) {
      return { valid: false, problem: 'empty' };
    }
    
    for (const item of items) {
      const validation = isGroup(item)
        ? this.validateConditions(item)
        : this.validateCondition(item);
      if (!validation.valid) return validation;
    }
    
    return { valid: true };
  }

  validateCondition(condition) {
    const problem = findConditionProblem(condition);
    return problem ? { valid: false, problem, condition } : { valid: true };
  }
  
  destroy() {
    // Clean up event listeners when destroying the instance
    this.removeEventListeners();
    this.clickHandler = null;
    this.changeHandler = null;
    this.inputHandler = null;
  }
}

/** What a row shows that cannot be edited. A condition that cannot be described is shown as it is stored */
function getFixedText(condition) {
  return typeof condition?.subject === 'string' ? describeCondition(condition) : JSON.stringify(condition);
}

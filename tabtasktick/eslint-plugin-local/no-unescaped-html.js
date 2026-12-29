/**
 * ESLint rule: no-unescaped-html
 *
 * Flags values that end up in HTML without being escaped. Page titles, addresses, group names and
 * imported data are written by others: inserted as they are, they can add elements to our pages.
 *
 * Checked:
 *   - every ${value} in a template literal that contains HTML
 *   - values assigned to .innerHTML / .outerHTML or passed to insertAdjacentHTML()
 *
 * A value passes if it is escaped (escapeHtml, safeColor) or can be traced to something harmless:
 * literals, numbers, translations, other checked HTML, and variables, lookup tables and functions
 * of the same file that only hold or return such values.
 *
 * What cannot be traced must be escaped. The exception is HTML that a caller passes in: name that
 * parameter or property ...Html, and functions of other files that return HTML render... or ...Html.
 */

const HTML_TAG = /<[a-z!/]/i;
const HTML_NAME = /Html$/;
const HTML_FUNCTION = /^render[A-Z]|Html$/;
const HTML_PROPS = new Set(['innerHTML', 'outerHTML']);

const SAFE_FUNCTIONS = new Set(['escapeHtml', 'safeColor', 'Number', 'parseInt', 'parseFloat', 'Boolean']);
const PASS_THROUGH_FUNCTIONS = new Set(['String', 't', 'tPlural']); // As safe as their arguments
const SAFE_METHODS = new Set([
  'toFixed', 'toISOString', 'toLocaleString', 'toLocaleDateString', 'toLocaleTimeString', 'indexOf', 'includes', 'some', 'every', 'has'
]);
const PASS_THROUGH_METHODS = new Set([ // As safe as the value they are called on
  'join', 'slice', 'filter', 'trim', 'toLowerCase', 'toUpperCase', 'substring', 'split', 'sort', 'reverse', 'repeat'
]);
const SAFE_PROPS = new Set(['length', 'size']);

const nameOf = node => (node?.type === 'Identifier' || node?.type === 'PrivateIdentifier' ? node.name : undefined);
const isHtmlTemplate = node => node.type === 'TemplateLiteral' && node.quasis.some(quasi => HTML_TAG.test(quasi.value.cooked ?? ''));
const isFunction = node => /Function/.test(node?.type ?? '');

/** All nodes below `root`, without those in nested functions unless `deep` */
function* descendants(root, visitorKeys, deep) {
  for (const key of visitorKeys[root.type] ?? []) {
    for (const child of [root[key]].flat()) {
      if (!child) continue;
      yield child;
      if (deep || !isFunction(child)) yield* descendants(child, visitorKeys, deep);
    }
  }
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Require values to be escaped before they are inserted into HTML.', recommended: true },
    messages: {
      unescaped: 'This value is inserted into HTML unescaped. Pass it through escapeHtml() from services/utils/html.js.'
    },
    schema: []
  },

  create(context) {
    const { sourceCode } = context;
    const { visitorKeys } = sourceCode;
    const inProgress = new Set(); // Stops at variables and functions that refer to themselves

    const once = (node, check) => {
      if (inProgress.has(node)) return true;
      inProgress.add(node);
      try {
        return check();
      } finally {
        inProgress.delete(node);
      }
    };

    function findVariable(node) {
      for (let scope = sourceCode.getScope(node); scope; scope = scope.upper) {
        const variable = scope.set.get(node.name);
        if (variable) return variable;
      }
      return null;
    }

    /** What a function returns is safe */
    function returnsSafe(fn) {
      if (!isFunction(fn)) return false;
      return once(fn, () => {
        if (fn.body.type !== 'BlockStatement') return isSafe(fn.body);
        const returns = [...descendants(fn.body, visitorKeys, false)].filter(node => node.type === 'ReturnStatement');
        return returns.every(node => !node.argument || isSafe(node.argument));
      });
    }

    function findMethod(name) {
      const isMethod = node => node.type === 'MethodDefinition' && nameOf(node.key) === name;
      return [...descendants(sourceCode.ast, visitorKeys, true)].find(isMethod)?.value;
    }

    /** Everything that is written to a variable, or pushed onto an array in it, is safe */
    function isSafeVariable(node) {
      const variable = findVariable(node);
      const definition = variable?.defs[0];
      if (!definition) return false;
      if (definition.type === 'FunctionName') return false;
      if (definition.type === 'Parameter') return isItemOfSafeArray(definition);
      if (definition.type !== 'Variable' || definition.node.id.type !== 'Identifier') return false;

      return once(variable, () => variable.references.every(({ identifier, writeExpr }) => {
        if (writeExpr && !isSafe(writeExpr)) return false;
        const call = identifier.parent?.parent;
        const isAdded = identifier.parent?.type === 'MemberExpression' && identifier.parent.object === identifier &&
          call?.type === 'CallExpression' && ['push', 'unshift'].includes(nameOf(identifier.parent.property));
        return !isAdded || call.arguments.every(isSafe);
      }));
    }

    /** The parameter of `['open', 'done'].map(status => ...)` */
    function isItemOfSafeArray({ node: fn, name }) {
      const call = fn.parent;
      return fn.params[0] === name && call.type === 'CallExpression' && call.arguments[0] === fn &&
        call.callee.type === 'MemberExpression' && nameOf(call.callee.property) === 'map' && isSafe(call.callee.object);
    }

    function isSafeCall({ callee, arguments: args }) {
      if (callee.type === 'Identifier') {
        if (SAFE_FUNCTIONS.has(callee.name)) return true;
        if (PASS_THROUGH_FUNCTIONS.has(callee.name)) return args.every(isSafe);
        const definition = findVariable(callee)?.defs[0];
        if (definition?.type === 'ImportBinding') return HTML_FUNCTION.test(callee.name);
        return returnsSafe(definition?.type === 'FunctionName' ? definition.node : definition?.node.init);
      }
      if (callee.type !== 'MemberExpression') return false;

      const { object, property } = callee;
      const name = nameOf(property);
      if (object.type === 'ThisExpression') return returnsSafe(findMethod(name));
      if (nameOf(object) === 'Math' || SAFE_METHODS.has(name)) return true;
      if (name === 'map') return returnsSafe(args[0]);
      if (PASS_THROUGH_METHODS.has(name)) return isSafe(object) && (name !== 'join' || args.every(isSafe));
      return HTML_FUNCTION.test(name ?? '');
    }

    function isSafeProperty({ object, property, computed }) {
      const name = nameOf(property);
      if (!computed && (HTML_NAME.test(name) || SAFE_PROPS.has(name))) return true;
      if (!computed && HTML_PROPS.has(name)) return true; // Was checked when it was set
      return object.type !== 'ThisExpression' && isSafe(object); // An entry of a safe lookup table
    }

    function isSafe(node) {
      switch (node.type) {
      case 'Literal':
      case 'UnaryExpression':
      case 'UpdateExpression':
        return true;
      case 'TemplateLiteral':
        return isHtmlTemplate(node) || node.expressions.every(isSafe); // HTML templates are checked on their own
      case 'ConditionalExpression':
        return isSafe(node.consequent) && isSafe(node.alternate);
      case 'LogicalExpression': // The left side of && is only shown if it is falsy, such as ''
        return (node.operator === '&&' || isSafe(node.left)) && isSafe(node.right);
      case 'BinaryExpression':
        return node.operator !== '+' || (isSafe(node.left) && isSafe(node.right));
      case 'ArrayExpression':
        return node.elements.every(element => !element || isSafe(element));
      case 'ObjectExpression':
        return node.properties.every(property => property.type === 'Property' && isSafe(property.value));
      case 'SpreadElement':
      case 'AwaitExpression':
      case 'ChainExpression':
        return isSafe(node.argument ?? node.expression);
      case 'CallExpression':
        return isSafeCall(node);
      case 'MemberExpression':
        return isSafeProperty(node);
      case 'Identifier':
        return HTML_NAME.test(node.name) || node.name === 'undefined' || isSafeVariable(node);
      default:
        return false;
      }
    }

    const check = node => {
      if (node && !isSafe(node)) context.report({ node, messageId: 'unescaped' });
    };

    return {
      TemplateLiteral(node) {
        if (isHtmlTemplate(node)) node.expressions.forEach(check);
      },
      AssignmentExpression(node) {
        if (node.left.type === 'MemberExpression' && HTML_PROPS.has(nameOf(node.left.property))) check(node.right);
      },
      CallExpression(node) {
        if (node.callee.type === 'MemberExpression' && nameOf(node.callee.property) === 'insertAdjacentHTML') check(node.arguments[1]);
      }
    };
  }
};

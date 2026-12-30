import { formatActionCounts, formatRuleActivityMessage, getActivityText } from '../services/utils/activityFormatter.js';

test('entries of the history start with a capital letter, names of rules stay as they are', () => {
  const details = formatActionCounts({ 'close-duplicates': 1, suspend: 2 });
  expect(details).toBe('closed duplicate 1 tab, suspended 2 tabs'); // Also used within sentences
  expect(getActivityText({ action: 'close', details })).toBe('Closed duplicate 1 tab, suspended 2 tabs');
  expect(getActivityText({ action: 'rule', details: 'eBay: closed 1 tab (repeat)' })).toBe('eBay: closed 1 tab (repeat)');
});

test('entries of rules say why the rule has run', () => {
  const results = { rules: [{ actions: [{ action: 'close', success: true }, { action: 'close', success: false }] }] };
  const describe = triggerType => formatRuleActivityMessage('eBay', results, triggerType);
  expect(['manual', 'immediate', 'repeat', 'once'].map(describe)).toEqual([
    'eBay: closed 1 tab (manual)',
    'eBay: closed 1 tab (on tab events)',
    'eBay: closed 1 tab (repeating)',
    'eBay: closed 1 tab (one-time)'
  ]);
});

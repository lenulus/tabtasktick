import { parseDuration, splitDuration } from '../lib/utils/time.js';

describe('parseDuration', () => {
  describe('valid duration strings', () => {
    test('parses minutes correctly', () => {
      expect(parseDuration('1m')).toBe(60 * 1000);
      expect(parseDuration('30m')).toBe(30 * 60 * 1000);
      expect(parseDuration('60m')).toBe(60 * 60 * 1000);
    });

    test('parses hours correctly', () => {
      expect(parseDuration('1h')).toBe(60 * 60 * 1000);
      expect(parseDuration('2h')).toBe(2 * 60 * 60 * 1000);
      expect(parseDuration('24h')).toBe(24 * 60 * 60 * 1000);
    });

    test('parses days correctly', () => {
      expect(parseDuration('1d')).toBe(24 * 60 * 60 * 1000);
      expect(parseDuration('2d')).toBe(2 * 24 * 60 * 60 * 1000);
      expect(parseDuration('7d')).toBe(7 * 24 * 60 * 60 * 1000);
    });
  });

  test('parses decimals, which the number fields of the rule editor accept', () => {
    expect(parseDuration('1.5h')).toBe(90 * 60 * 1000);
    expect(parseDuration('0.5m')).toBe(30 * 1000);
  });

  describe('number pass-through', () => {
    test('returns numbers unchanged', () => {
      expect(parseDuration(1000)).toBe(1000);
      expect(parseDuration(60000)).toBe(60000);
      expect(parseDuration(0)).toBe(0);
    });
  });

  describe('invalid inputs', () => {
    test('returns 0 for invalid strings', () => {
      expect(parseDuration('invalid')).toBe(0);
      expect(parseDuration('1x')).toBe(0);
      expect(parseDuration('abc')).toBe(0);
      expect(parseDuration('')).toBe(0);
    });

    test('returns 0 for malformed duration strings', () => {
      expect(parseDuration('m')).toBe(0);
      expect(parseDuration('h')).toBe(0);
      expect(parseDuration('d')).toBe(0);
      expect(parseDuration('1')).toBe(0);
      expect(parseDuration('1 h')).toBe(0); // space not allowed
      expect(parseDuration('.5h')).toBe(0);
      expect(parseDuration('1.2.3h')).toBe(0);
    });

    test('returns 0 for non-string, non-number types', () => {
      expect(parseDuration(null)).toBe(0);
      expect(parseDuration(undefined)).toBe(0);
      expect(parseDuration({})).toBe(0);
      expect(parseDuration([])).toBe(0);
      expect(parseDuration(true)).toBe(0);
    });
  });

  describe('edge cases', () => {
    test('handles zero values', () => {
      expect(parseDuration('0m')).toBe(0);
      expect(parseDuration('0h')).toBe(0);
      expect(parseDuration('0d')).toBe(0);
    });

    test('handles large values', () => {
      expect(parseDuration('999m')).toBe(999 * 60 * 1000);
      expect(parseDuration('999h')).toBe(999 * 60 * 60 * 1000);
      expect(parseDuration('365d')).toBe(365 * 24 * 60 * 60 * 1000);
    });
  });

  describe('common use cases', () => {
    test('typical snooze durations', () => {
      expect(parseDuration('15m')).toBe(15 * 60 * 1000);
      expect(parseDuration('1h')).toBe(60 * 60 * 1000);
      expect(parseDuration('4h')).toBe(4 * 60 * 60 * 1000);
      expect(parseDuration('1d')).toBe(24 * 60 * 60 * 1000);
    });
  });
});

describe('splitDuration', () => {
  test.each([
    ['30m', 30, 'm'], ['24h', 24, 'h'], ['60m', 60, 'm'], ['7d', 7, 'd'], // As they were entered
    ['1.5h', 90, 'm'], ['90s', 2, 'm'], ['10s', 1, 'm'],
    [1800000, 30, 'm'], [7200000, 2, 'h'], [172800000, 2, 'd']
  ])('%s', (duration, value, unit) => {
    expect(splitDuration(duration)).toEqual({ value, unit });
  });

  test.each(['', 'soon', '0h', 0, null, undefined])('%s is no duration', duration => {
    expect(splitDuration(duration)).toBeNull();
  });
});

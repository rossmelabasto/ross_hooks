import { describe, expect, it } from 'vitest';
import {
  formatAgo,
  formatClock,
  formatDuration,
  formatPercentile,
  formatRate,
  humanize,
  plainText,
  plural,
} from '@/lib/format';

it('formats durations from milliseconds to days', () => {
  expect(
    [0, 7, 999, 1000, 2240, 59_990, 90_000, 3_600_000, 32_700_000, 90_000_000].map(formatDuration),
  ).toEqual([
    '<1 ms',
    '7 ms',
    '999 ms',
    '1 s',
    '2.2 s',
    '1 min',
    '1 min 30 s',
    '1 h',
    '9 h 5 min',
    '1 d 1 h',
  ]);
});

describe('formatRate', () => {
  it('never hides a failure or a success by rounding', () => {
    expect(formatRate(99_999, 100_000)).toBe('99.9%');
    expect(formatRate(1, 100_000)).toBe('0.1%');
    expect(formatRate(5, 5)).toBe('100%');
    expect(formatRate(0, 5)).toBe('0%');
    expect(formatRate(0, 0)).toBe('No data');
  });
});

it('marks percentiles as estimates', () => {
  expect(formatPercentile({ ms: 4487, bucket: 7, above: false })).toBe('≈ 4.5 s');
  expect(formatPercentile({ ms: 10_000, bucket: 9, above: true })).toBe('> 10 s');
  expect(formatPercentile(undefined)).toBe('No data');
});

it('tells the time since a date, also when the clocks disagree', () => {
  const now = Date.parse('2026-12-24T12:00:00Z');
  expect(formatAgo('2026-12-24T12:00:09Z', now)).toBe('just now');
  expect(formatAgo('2026-12-24T11:59:20Z', now)).toBe('40 s ago');
  expect(formatAgo('2026-12-24T09:30:00Z', now)).toBe('2 h ago');
  expect(formatAgo('2026-12-20T09:30:00Z', now)).toBe('4 d ago');
  expect(formatClock('2026-12-24T12:00:09Z', 'America/La_Paz')).toBe('08:00:09');
});

it('shows control and direction characters instead of obeying them', () => {
  expect(plainText('ok\r\n\ttab')).toBe('ok\n\ttab');
  expect(plainText('a\u202eb\u0000c\u001b[31m')).toBe('a\ufffdb\ufffdc\ufffd[31m');
  expect(plainText('la firma no es válida ✓')).toBe('la firma no es válida ✓');
});

it('writes counts and codes as words', () => {
  expect(plural(1, 'delivery', 'deliveries')).toBe('1 delivery');
  expect(plural(1200, 'attempt')).toBe('1,200 attempts');
  expect(humanize('expired_token')).toBe('Expired token');
});

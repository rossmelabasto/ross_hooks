import { LATENCY_BUCKETS_MS, type StatsBucket } from '@ross-hooks/core';
import { describe, expect, it } from 'vitest';
import { columns, estimatePercentile, LATENCY_LIMITS_MS, niceMax, total } from '@/lib/stats';

const counts = (values: Record<number, number>) =>
  Array.from({ length: 10 }, (_, i) => values[i] ?? 0);
const bucket = (hour: string, values: Partial<StatsBucket> = {}): StatsBucket => ({
  hour,
  events: 0,
  delivered: 0,
  dead: 0,
  attempts: 0,
  failedAttempts: 0,
  latency: counts({}),
  ...values,
});

it('uses the same latency ranges as the backend', () => {
  expect(LATENCY_LIMITS_MS).toEqual(LATENCY_BUCKETS_MS);
});

describe('estimatePercentile', () => {
  it('has no answer without data', () => {
    expect(estimatePercentile(counts({}), 0.5)).toBeUndefined();
  });
  it('interpolates inside the range that holds the rank', () => {
    expect(estimatePercentile(counts({ 0: 100 }), 0.5)).toEqual({
      ms: 12.5,
      bucket: 0,
      above: false,
    });
    // Rank 95 is the 45th of the 50 attempts between 250 and 500 ms.
    expect(estimatePercentile(counts({ 0: 50, 4: 50 }), 0.95)?.ms).toBeCloseTo(475);
  });
  it('skips empty ranges at a boundary', () => {
    expect(estimatePercentile(counts({ 0: 50, 7: 50 }), 0.5)).toMatchObject({ bucket: 0, ms: 25 });
  });
  it('does not invent a number for the open range', () => {
    expect(estimatePercentile(counts({ 9: 3 }), 0.5)).toEqual({
      ms: 10000,
      bucket: 9,
      above: true,
    });
  });
});

describe('columns', () => {
  it('joins hours aligned to the day and keeps every count', () => {
    const buckets = ['04', '05', '06', '07'].map((h) =>
      bucket(`2026-12-24T${h}`, { attempts: 2, failedAttempts: 1, latency: counts({ 0: 2 }) }),
    );
    const joined = columns(buckets, 6);
    expect(joined.map(({ from, attempts }) => [from, attempts])).toEqual([
      ['2026-12-24T00:00:00.000Z', 4],
      ['2026-12-24T06:00:00.000Z', 4],
    ]);
    expect(total(joined)).toEqual(total(buckets));
  });
});

it('rounds the axis up, never down', () => {
  expect([0, 3, 7, 113, 1000, 1001].map(niceMax)).toEqual([4, 4, 8, 120, 1000, 1200]);
});

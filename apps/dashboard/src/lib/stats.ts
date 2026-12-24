import type { LATENCY_BUCKETS_MS } from '@ross-hooks/core';
import type { StatsBucket } from './types';

// Typed against core, so a change there breaks the build. Importing the value would ship the AWS SDK.
export const LATENCY_LIMITS_MS: typeof LATENCY_BUCKETS_MS = [
  25, 50, 100, 250, 500, 1000, 2500, 5000, 10000,
];

export type Totals = Omit<StatsBucket, 'hour'>;

export function total(buckets: readonly Totals[]): Totals {
  const sum = {
    events: 0,
    delivered: 0,
    dead: 0,
    attempts: 0,
    failedAttempts: 0,
    latency: Array.from({ length: LATENCY_LIMITS_MS.length + 1 }, () => 0),
  };
  for (const bucket of buckets) {
    sum.events += bucket.events;
    sum.delivered += bucket.delivered;
    sum.dead += bucket.dead;
    sum.attempts += bucket.attempts;
    sum.failedAttempts += bucket.failedAttempts;
    bucket.latency.forEach((count, i) => {
      sum.latency[i] = (sum.latency[i] ?? 0) + count;
    });
  }
  return sum;
}

export type Percentile = { ms: number; bucket: number; above: boolean };

/**
 * Only counts per range are stored, so this assumes attempts are spread evenly inside a range.
 * The last range has no upper limit: there the answer is "above 10 s".
 */
export function estimatePercentile(counts: readonly number[], p: number): Percentile | undefined {
  const all = counts.reduce((a, b) => a + b, 0);
  if (all === 0) return undefined;
  const rank = p * all;
  let seen = 0;
  for (const [bucket, count] of counts.entries()) {
    if (count === 0 || seen + count < rank) {
      seen += count;
      continue;
    }
    const from = LATENCY_LIMITS_MS[bucket - 1] ?? 0;
    const to = LATENCY_LIMITS_MS[bucket];
    if (to === undefined) return { ms: from, bucket, above: true };
    return { ms: from + ((rank - seen) / count) * (to - from), bucket, above: false };
  }
  return undefined;
}

export interface Column extends Totals {
  from: string;
  hours: number;
}

/** Joins hours into wider columns, aligned to the UTC day so they do not shift every hour. */
export function columns(buckets: readonly StatsBucket[], hours: number): Column[] {
  const groups = Map.groupBy(buckets, ({ hour }) => {
    const start = Math.floor(Number(hour.slice(11)) / hours) * hours;
    return `${hour.slice(0, 11)}${String(start).padStart(2, '0')}:00:00.000Z`;
  });
  return [...groups].map(([from, group]) => ({ from, hours, ...total(group) }));
}

/** A round axis limit that is at least `max`. */
export function niceMax(max: number): number {
  if (max <= 4) return 4;
  const power = 10 ** Math.floor(Math.log10(max));
  const step = [1, 1.2, 1.6, 2, 3, 4, 5, 6, 8, 10].find((n) => n * power >= max) ?? 10;
  return Math.round(step * power);
}

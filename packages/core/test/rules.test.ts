import { describe, expect, it } from 'vitest';
import {
  backoffMs,
  classify,
  DEFAULT_RETRY_SCHEDULE,
  decideNextStep,
  delaySecondsUntil,
  latencyBucket,
  matchesEventType,
  parseRetryAfter,
} from '../src/index.ts';

const middle = () => 0.5;

describe('retry decisions', () => {
  it.each([
    [{ statusCode: 200 }, 'success'],
    [{ statusCode: 204 }, 'success'],
    [{ statusCode: 302 }, 'retryable'],
    [{ statusCode: 404 }, 'retryable'],
    [{ statusCode: 503 }, 'retryable'],
    [{ statusCode: 410 }, 'permanent'],
    [{ errorKind: 'timeout' }, 'retryable'],
    [{ errorKind: 'blocked_address' }, 'permanent'],
    [{ errorKind: 'endpoint_inactive' }, 'permanent'],
  ] as const)('classifies %j as %s', (result, outcome) => {
    expect(classify(result)).toBe(outcome);
  });

  it('waits longer after each failure and gives up after the last one', () => {
    const waits = DEFAULT_RETRY_SCHEDULE.map((_, i) => backoffMs(i + 1, undefined, middle)!);
    expect(waits).toEqual(DEFAULT_RETRY_SCHEDULE.map((s) => s * 1000));
    const last = DEFAULT_RETRY_SCHEDULE.length + 1;
    expect(decideNextStep({ statusCode: 500 }, last)).toEqual({
      action: 'give_up',
      disableEndpoint: false,
    });
  });

  it('keeps jitter within 20 %', () => {
    expect(backoffMs(1, [10], () => 0)).toBe(8000);
    expect(backoffMs(1, [10], () => 1)).toBe(12000);
  });

  it('respects Retry-After when it is longer, up to six hours', () => {
    const step = (retryAfterSeconds: number) =>
      decideNextStep({ statusCode: 429, retryAfterSeconds }, 1, [10], middle);
    expect(step(60)).toEqual({ action: 'retry', delayMs: 60_000 });
    expect(step(1)).toEqual({ action: 'retry', delayMs: 10_000 });
    expect(step(1e9)).toEqual({ action: 'retry', delayMs: 21_600_000 });
  });

  it('reads both forms of Retry-After', () => {
    const now = Date.parse('2026-12-24T12:00:00Z');
    expect(parseRetryAfter('120')).toBe(120);
    expect(parseRetryAfter('Thu, 24 Dec 2026 12:01:00 GMT', now)).toBe(60);
    expect(parseRetryAfter('Thu, 24 Dec 2026 11:00:00 GMT', now)).toBe(0);
    expect(parseRetryAfter('soon')).toBeUndefined();
  });

  it('never asks SQS for more than 15 minutes', () => {
    expect(delaySecondsUntil(5_000, 0)).toBe(5);
    expect(delaySecondsUntil(0, 5_000)).toBe(0);
    expect(delaySecondsUntil(7_200_000, 0)).toBe(900);
  });
});

it('matches event types exactly, by prefix or all', () => {
  expect(matchesEventType(['invoice.paid'], 'invoice.paid')).toBe(true);
  expect(matchesEventType(['invoice.*'], 'invoice.paid')).toBe(true);
  expect(matchesEventType(['invoice.*'], 'invoices.paid')).toBe(false);
  expect(matchesEventType(['invoice.*'], 'invoice')).toBe(false);
  expect(matchesEventType(['*'], 'anything')).toBe(true);
  expect(matchesEventType([], 'anything')).toBe(false);
});

it('puts latencies in the right bucket', () => {
  expect([0, 25, 26, 10_000, 10_001].map(latencyBucket)).toEqual([0, 0, 1, 8, 9]);
});

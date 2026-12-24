import type { AttemptOutcome, ErrorKind } from './types.ts';

/** Seconds to wait after the 1st, 2nd… failed attempt. Eight attempts over about nine hours. */
export const DEFAULT_RETRY_SCHEDULE = [5, 30, 120, 600, 1800, 7200, 21600];
const MAX_RETRY_AFTER_SECONDS = 6 * 60 * 60;
const JITTER = 0.2;

export interface AttemptResult {
  statusCode?: number;
  errorKind?: ErrorKind;
  retryAfterSeconds?: number;
}

export type NextStep =
  | { action: 'complete' }
  | { action: 'retry'; delayMs: number }
  | { action: 'give_up'; disableEndpoint: boolean };

export function classify(result: AttemptResult): AttemptOutcome {
  const { statusCode, errorKind } = result;
  if (errorKind === 'blocked_address' || errorKind === 'endpoint_inactive') return 'permanent';
  if (statusCode === undefined) return 'retryable';
  if (statusCode >= 200 && statusCode < 300) return 'success';
  // 410 Gone is how a receiver says "stop". Everything else may be a bad deploy that gets fixed.
  return statusCode === 410 ? 'permanent' : 'retryable';
}

/** Jitter spreads the retries of an outage, so a recovering receiver is not hit all at once. */
export function backoffMs(
  failedAttempts: number,
  schedule: readonly number[] = DEFAULT_RETRY_SCHEDULE,
  random: () => number = Math.random,
): number | undefined {
  const base = schedule[failedAttempts - 1];
  if (base === undefined) return undefined;
  return Math.round(base * 1000 * (1 - JITTER + 2 * JITTER * random()));
}

/** `attempts` includes the one that just finished. */
export function decideNextStep(
  result: AttemptResult,
  attempts: number,
  schedule: readonly number[] = DEFAULT_RETRY_SCHEDULE,
  random: () => number = Math.random,
): NextStep {
  const outcome = classify(result);
  if (outcome === 'success') return { action: 'complete' };
  if (outcome === 'permanent') {
    return { action: 'give_up', disableEndpoint: result.statusCode === 410 };
  }
  const delay = backoffMs(attempts, schedule, random);
  if (delay === undefined) return { action: 'give_up', disableEndpoint: false };
  const asked = Math.min(result.retryAfterSeconds ?? 0, MAX_RETRY_AFTER_SECONDS) * 1000;
  return { action: 'retry', delayMs: Math.max(delay, asked) };
}

/** Retry-After is either seconds or an HTTP date. */
export function parseRetryAfter(value: string | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined;
  if (/^\d+$/.test(value.trim())) return Number(value);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, Math.ceil((date - now) / 1000));
}

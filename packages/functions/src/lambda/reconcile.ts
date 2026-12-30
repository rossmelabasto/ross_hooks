import type { Context } from 'aws-lambda';
import { depsFromEnv } from '../env.ts';
import { reconcileAll } from '../reconcile.ts';

const HOUR_MS = 3_600_000;
const TIME_TO_STOP_MS = 15_000;

const { store } = depsFromEnv();

export const handler = (_event: unknown, context: Context): Promise<void> =>
  reconcileAll(store, {
    sinceMs: 24 * HOUR_MS,
    // Longer than any normal wait in the queue. Restarting work that is only late would add a
    // second message for it, just when the queue is already behind.
    stuckAfterMs: HOUR_MS,
    outOfTime: () => context.getRemainingTimeInMillis() < TIME_TO_STOP_MS,
  });

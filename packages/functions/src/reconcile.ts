import type { App, Store } from '@ross-hooks/core';
import { fanOut } from './fan-out.ts';
import { log } from './log.ts';

export interface ReconcileResult {
  checked: number;
  fannedOut: number;
  rescheduled: number;
  /** False when time ran out before every event was checked. */
  complete: boolean;
}

export interface ReconcileOptions {
  sinceMs: number;
  stuckAfterMs: number;
  now?: number;
  /** Asked before each event: true stops the work there. */
  outOfTime?: () => boolean;
}

/**
 * Finds work that lost its queue message, for instance after an outage longer than the retries of
 * the stream, and starts it again. The table knows what is pending, so no queue has to be read.
 */
export async function reconcile(
  store: Store,
  appId: string,
  options: ReconcileOptions,
): Promise<ReconcileResult> {
  const now = options.now ?? Date.now();
  const result: ReconcileResult = { checked: 0, fannedOut: 0, rescheduled: 0, complete: true };
  const endpoints = await store.listEndpoints(appId);
  let cursor: string | undefined;
  do {
    const page = await store.listEvents(appId, 100, cursor);
    for (const event of page.items) {
      if (options.outOfTime?.()) return { ...result, complete: false };
      const age = now - Date.parse(event.createdAt);
      if (age > options.sinceMs) return result;
      if (age < options.stuckAfterMs) continue;
      result.checked++;
      if (event.endpointCount === undefined) {
        await fanOut(store, event, endpoints);
        result.fannedOut++;
        continue;
      }
      const detail = await store.getEventDetail(appId, event.id);
      for (const delivery of detail?.deliveries ?? []) {
        if (await store.rescheduleStuck(delivery, now - options.stuckAfterMs)) {
          result.rescheduled++;
        }
      }
    }
    cursor = page.cursor;
  } while (cursor);
  return result;
}

/** Checks every app. One that fails does not stop the others, but the run still ends in an error. */
export async function reconcileAll(store: Store, options: ReconcileOptions): Promise<void> {
  const apps: App[] = [];
  let cursor: string | undefined;
  do {
    const page = await store.listApps(100, cursor);
    apps.push(...page.items);
    cursor = page.cursor;
  } while (cursor);

  // A different first app each time: if the time is never enough, it is not always the same ones
  // that go unchecked.
  const start = Math.floor(Math.random() * apps.length);
  const problems: string[] = [];
  for (const app of [...apps.slice(start), ...apps.slice(0, start)]) {
    try {
      const result = await reconcile(store, app.id, options);
      const restarted = result.fannedOut + result.rescheduled;
      if (restarted > 0) log('warn', 'stuck work restarted', { appId: app.id, ...result });
      if (!result.complete) {
        problems.push(`${app.id}: out of time`);
        break;
      }
    } catch (error) {
      log('error', 'reconcile failed', { appId: app.id, error: String(error) });
      problems.push(`${app.id}: ${String(error)}`);
    }
  }
  log('info', 'reconcile finished', { apps: apps.length, problems: problems.length });
  if (problems.length > 0) throw new Error(`reconcile did not finish: ${problems.join('; ')}`);
}

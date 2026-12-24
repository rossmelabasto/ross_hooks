import type { Store } from '@ross-hooks/core';
import { fanOut } from './fan-out.ts';

export interface ReconcileResult {
  checked: number;
  fannedOut: number;
  rescheduled: number;
}

/**
 * Finds work that lost its queue message, for instance after an outage longer than the retries of
 * the stream, and starts it again. The table knows what is pending, so no queue has to be read.
 */
export async function reconcile(
  store: Store,
  appId: string,
  options: { sinceMs: number; stuckAfterMs: number; now?: number },
): Promise<ReconcileResult> {
  const now = options.now ?? Date.now();
  const result: ReconcileResult = { checked: 0, fannedOut: 0, rescheduled: 0 };
  const endpoints = await store.listEndpoints(appId);
  let cursor: string | undefined;
  do {
    const page = await store.listEvents(appId, 100, cursor);
    for (const event of page.items) {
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

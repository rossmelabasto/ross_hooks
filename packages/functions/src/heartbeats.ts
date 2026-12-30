import type { Heartbeat, Store } from '@ross-hooks/core';
import { log } from './log.ts';

const PAGE = 50;

const eventData = ({ name, everyMinutes, lastBeatAt }: Heartbeat) => ({
  project: name,
  everyMinutes,
  lastBeatAt,
});

/**
 * Saves a beat and, if the job was down, publishes that it is back. The event goes first: if
 * saving fails, the job repeats the call and the idempotency key avoids a second event.
 */
export async function receiveBeat(
  store: Store,
  appId: string,
  name: string,
  schedule: Pick<Heartbeat, 'everyMinutes' | 'graceMinutes'>,
): Promise<Heartbeat> {
  const before = await store.getHeartbeat(appId, name);
  if (before?.status === 'down') {
    await store.publish(appId, {
      type: 'heartbeat.recovered',
      data: { ...eventData(before), message: `It had been silent since ${before.lastBeatAt}` },
      idempotencyKey: `heartbeat-recovered-${name}-${before.dueAt}`,
    });
  }
  return store.beat(appId, name, schedule);
}

/**
 * Publishes an event for each job that went silent, once per silence. The event goes first here
 * too: dying between both steps repeats the call, never loses the warning.
 */
export async function checkHeartbeats(store: Store): Promise<number> {
  let missed = 0;
  let late: Heartbeat[];
  do {
    late = await store.lateHeartbeats(PAGE);
    for (const heartbeat of late) {
      await store.publish(heartbeat.appId, {
        type: 'heartbeat.missed',
        data: { ...eventData(heartbeat), message: `Last seen at ${heartbeat.lastBeatAt}` },
        idempotencyKey: `heartbeat-missed-${heartbeat.name}-${heartbeat.dueAt}`,
      });
      const { appId, name } = heartbeat;
      // Not marked means that it gave a beat just now, or that the index is behind.
      if (await store.markDown(heartbeat)) missed++;
      log('warn', 'heartbeat missed', { appId, name, dueAt: heartbeat.dueAt });
    }
    // The index can still show what was just marked, so only a full page is worth another look.
  } while (late.length === PAGE);
  return missed;
}

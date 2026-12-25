import type { Delivery } from '@ross-hooks/core';
import { expect, it } from 'vitest';
import { startHarness, until } from './harness.ts';

const EVENTS = 150;

/** Same numbers on every run. Which call takes each one still depends on timing. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 2 ** 32;
    return state / 2 ** 32;
  };
}

it('loses nothing while workers crash, messages repeat and receivers fail', async () => {
  const random = seeded(42);
  const crashes = { beforeWork: 0, afterSending: 0, afterSaving: 0, dispatcher: 0 };
  const calls = { ...crashes };
  const chance = (probability: number, name: keyof typeof crashes) => {
    // The second call always crashes: with luck alone, a run could skip a kind of crash.
    calls[name]++;
    if (random() >= probability && calls[name] !== 2) return false;
    crashes[name]++;
    return true;
  };
  const answers = new Map<string, number>();

  const system = await startHarness({
    retrySchedule: '0.1,0.1,0.1,0.1,0.1,0.1,0.1,0.1',
    leaseMs: 800,
    timeoutMs: 400,
    visibilityTimeoutSeconds: 1,
    workers: 8,
    behaviour: ({ path, id }) => {
      const roll = random();
      if (roll < 0.15) return 500;
      if (roll < 0.2) return 'drop';
      answers.set(`${id}|${path}`, (answers.get(`${id}|${path}`) ?? 0) + 1);
      return 200;
    },
    wrapDeliver: (deliver) => async (batch) => {
      if (chance(0.03, 'beforeWork')) throw new Error('chaos: crashed before working');
      // SQS may hand out a message twice at the same moment.
      const [result] = await Promise.all([deliver(batch), deliver(batch)]);
      if (chance(0.03, 'afterSaving')) throw new Error('chaos: crashed after saving');
      return result;
    },
    wrapDispatch: (dispatch) => async (batch) => {
      const result = await dispatch(batch);
      if (chance(0.1, 'dispatcher')) throw new Error('chaos: the stream batch runs again');
      return result;
    },
  });

  try {
    const { store } = system.deps;
    const finish = store.finish.bind(store);
    store.finish = async (...args) => {
      if (chance(0.05, 'afterSending')) throw new Error('chaos: crashed after sending');
      return finish(...args);
    };

    const paths = new Map([
      [await system.endpoint('/one'), '/one'],
      [await system.endpoint('/two'), '/two'],
    ]);
    const ids: string[] = [];
    for (let i = 0; i < EVENTS; i += 25) {
      const batch = Array.from({ length: 25 }, (_, n) =>
        system.call('POST', '/v1/events', { type: 'chaos.test', data: { n: i + n } }),
      );
      ids.push(...(await Promise.all(batch)).map((answer) => answer.body.id));
    }

    const deliveries: Delivery[] = [];
    for (const id of ids) {
      const detail = await until(
        `event ${id} is finished`,
        async () => {
          const found = await store.getEventDetail(system.app.id, id);
          const done = found?.deliveries.filter((d) => ['delivered', 'dead'].includes(d.status));
          return done?.length === 2 && found;
        },
        60_000,
      );
      deliveries.push(...detail.deliveries);
      for (const delivery of detail.deliveries) {
        const attempts = detail.attempts.filter((a) => a.endpointId === delivery.endpointId);
        expect(attempts.map((a) => a.n)).toEqual(attempts.map((_, i) => i + 1));
        expect(attempts).toHaveLength(delivery.totalAttempts);
      }
    }

    expect(deliveries).toHaveLength(EVENTS * 2);
    for (const { status, eventId, endpointId } of deliveries) {
      expect(status).toBe('delivered');
      expect(answers.get(`${eventId}|${paths.get(endpointId)}`) ?? 0).toBeGreaterThan(0);
    }
    // The test proves nothing unless every kind of crash really happened.
    for (const [name, count] of Object.entries(crashes)) expect(count, name).toBeGreaterThan(0);
    const repeated = [...answers.values()].filter((times) => times > 1).length;
    console.info(JSON.stringify({ deliveries: deliveries.length, repeated, crashes }));
  } finally {
    await system.stop();
  }
}, 90_000);

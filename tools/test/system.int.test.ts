import { randomUUID } from 'node:crypto';
import type { Attempt, Delivery } from '@ross-hooks/core';
import { reconcile } from '@ross-hooks/functions';
import { afterEach, describe, expect, it } from 'vitest';
import { type HarnessOptions, startHarness, until } from './harness.ts';

let system: Awaited<ReturnType<typeof startHarness>>;
const start = async (options?: HarnessOptions) => {
  system = await startHarness(options);
  return system;
};
afterEach(() => system.stop());

const finished = (id: string, count = 1) =>
  until(`event ${id} is finished`, async () => {
    const { body } = await system.call('GET', `/v1/events/${id}`);
    const done = body.deliveries.filter((d: Delivery) => ['delivered', 'dead'].includes(d.status));
    return done.length === count && body;
  });

describe('delivery', () => {
  it('sends a signed event to every endpoint that asked for it, and to no other', async () => {
    const { call, endpoint, receiver } = await start();
    await endpoint('/all');
    await endpoint('/invoices', ['invoice.*']);
    await endpoint('/users', ['user.created']);
    const { status, body } = await call('POST', '/v1/events', {
      type: 'invoice.paid',
      data: { total: 10 },
    });
    expect(status).toBe(202);
    const detail = await finished(body.id, 2);
    expect(detail.event).toMatchObject({
      type: 'invoice.paid',
      data: { total: 10 },
      endpointCount: 2,
    });
    expect(receiver.received.map((r) => r.path).sort()).toEqual(['/all', '/invoices']);
    expect(receiver.received.every((r) => r.signatureOk && r.id === body.id)).toBe(true);
    expect(JSON.parse(receiver.received[0]!.body)).toMatchObject({
      type: 'invoice.paid',
      data: { total: 10 },
    });
  });

  it('retries until the receiver recovers, always with the same id and content', async () => {
    const { call, endpoint, receiver } = await start({
      behaviour: (_, times) => (times < 3 ? 503 : 200),
    });
    await endpoint('/flaky');
    const { body } = await call('POST', '/v1/events', { type: 'a.b', data: 1 });
    const detail = await finished(body.id);
    expect(detail.deliveries[0]).toMatchObject({ status: 'delivered', attempts: 3, seq: 3 });
    expect(detail.deliveries[0]).not.toHaveProperty('leaseToken');
    expect(detail.attempts.map((a: Attempt) => a.statusCode)).toEqual([503, 503, 200]);
    expect(new Set(receiver.received.map((r) => r.body)).size).toBe(1);
  });

  it('keeps what could not be delivered, and sends it again on request', async () => {
    let broken = true;
    const { call, endpoint } = await start({ behaviour: () => (broken ? 500 : 200) });
    const ep = await endpoint('/down');
    const { body } = await call('POST', '/v1/events', { type: 'a.b', data: null });
    const dead = await finished(body.id);
    expect(dead.deliveries[0]).toMatchObject({ status: 'dead', attempts: 4, lastStatusCode: 500 });
    const list = await until('it is listed as dead', async () => {
      const page = await call('GET', '/v1/deliveries/dead');
      return page.body.items.length === 1 && page.body.items;
    });
    expect(list[0]).toMatchObject({ eventId: body.id, endpointId: ep });

    broken = false;
    expect((await call('POST', '/v1/deliveries/dead/replay', {})).body).toEqual({
      replayed: 1,
      hasMore: false,
    });
    const again = await finished(body.id);
    expect(again.deliveries[0]).toMatchObject({
      status: 'delivered',
      attempts: 1,
      totalAttempts: 5,
    });
    expect(again.attempts).toHaveLength(5);
    expect((await call('GET', '/v1/deliveries/dead')).body.items).toEqual([]);
  });

  it('replays in bulk only what can succeed: chosen and active endpoints', async () => {
    const { call, endpoint } = await start({ behaviour: () => 500, retrySchedule: '0.1' });
    const one = await endpoint('/one');
    const two = await endpoint('/two');
    const { body } = await call('POST', '/v1/events', { type: 'a.b', data: 1 });
    await finished(body.id, 2);
    await until('both are listed', async () => {
      return (await call('GET', '/v1/deliveries/dead')).body.items.length === 2;
    });
    await call('PATCH', `/v1/endpoints/${one}`, { status: 'paused' });
    const replay = async (endpointId?: string) =>
      (await call('POST', '/v1/deliveries/dead/replay', { endpointId })).body;
    expect(await replay(one)).toEqual({ replayed: 0, hasMore: false });
    expect(await replay()).toEqual({ replayed: 1, hasMore: false });
    const again = await finished(body.id, 2);
    expect(again.deliveries.find((d: Delivery) => d.endpointId === two).totalAttempts).toBe(4);
  });

  it('gives up on slow receivers and records the reason', async () => {
    const { call, endpoint } = await start({
      behaviour: () => 'hang',
      timeoutMs: 150,
      retrySchedule: '0.1',
    });
    await endpoint('/slow');
    const { body } = await call('POST', '/v1/events', { type: 'a.b', data: {} });
    const detail = await finished(body.id);
    expect(detail.attempts).toHaveLength(2);
    expect(detail.attempts[0]).toMatchObject({ errorKind: 'timeout', outcome: 'retryable' });
  });

  it('stops for good and disables the endpoint on 410 Gone', async () => {
    const { call, endpoint } = await start({ behaviour: () => 410 });
    const ep = await endpoint('/gone');
    const { body } = await call('POST', '/v1/events', { type: 'a.b', data: {} });
    expect((await finished(body.id)).attempts).toHaveLength(1);
    const off = await until('the endpoint is disabled', async () => {
      const res = await call('GET', `/v1/endpoints/${ep}`);
      return res.body.endpoint.status === 'disabled' && res.body.endpoint;
    });
    expect(off.disabledReason).toMatch(/410/);
    const next = await call('POST', '/v1/events', { type: 'a.b', data: {} });
    await until('the fan-out finds no endpoints', async () => {
      const res = await call('GET', `/v1/events/${next.body.id}`);
      return res.body.event.endpointCount === 0;
    });
    const back = await call('PATCH', `/v1/endpoints/${ep}`, { status: 'active' });
    expect(back.body.endpoint).toMatchObject({ status: 'active', consecutiveFailures: 0 });
    expect(back.body.endpoint.disabledReason).toBeUndefined();
  });

  it('disables an endpoint after too many dead deliveries in a row', async () => {
    const { call, endpoint } = await start({
      behaviour: () => 500,
      retrySchedule: '0.1',
      disableAfter: 3,
    });
    const ep = await endpoint('/broken');
    for (let i = 0; i < 3; i++) await call('POST', '/v1/events', { type: 'a.b', data: i });
    await until('the endpoint is disabled', async () => {
      const res = await call('GET', `/v1/endpoints/${ep}`);
      return res.body.endpoint.status === 'disabled';
    });
  });

  it('counts events, attempts and results per hour', async () => {
    const { call, endpoint } = await start({ behaviour: (_, times) => (times === 1 ? 500 : 200) });
    await endpoint('/x');
    await Promise.all([1, 2, 3].map((data) => call('POST', '/v1/events', { type: 'a.b', data })));
    const total = await until('stats add up', async () => {
      const { body } = await call('GET', '/v1/stats?hours=2');
      const sum = (name: string) =>
        body.buckets.reduce((t: number, b: Record<string, number>) => t + b[name]!, 0);
      return (
        sum('delivered') === 3 && {
          events: sum('events'),
          attempts: sum('attempts'),
          failed: sum('failedAttempts'),
        }
      );
    });
    expect(total).toEqual({ events: 3, attempts: 6, failed: 3 });
  });
});

describe('recovery', () => {
  it('restarts deliveries and fan-outs whose messages were lost, once', async () => {
    let losing = true;
    const { app, call, deps, endpoint, receiver } = await start({
      // Both failures of a long outage: records given up on, and messages that never arrive.
      wrapDispatch: (dispatch) => async (batch) =>
        losing && batch.Records.some((r) => r.dynamodb?.NewImage?.type?.S === 'lost.event')
          ? { batchItemFailures: [] }
          : dispatch(batch),
      wrapDeliver: (deliver) => async (batch) =>
        losing ? { batchItemFailures: [] } : deliver(batch),
    });
    await endpoint('/later');
    const lostMessage = (await call('POST', '/v1/events', { type: 'a.b', data: 1 })).body.id;
    await until('the first event was fanned out', async () => {
      return (await call('GET', `/v1/events/${lostMessage}`)).body.deliveries.length === 1;
    });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const lostFanOut = (await call('POST', '/v1/events', { type: 'lost.event', data: 2 })).body.id;
    await new Promise((resolve) => setTimeout(resolve, 700));
    losing = false;

    const options = { sinceMs: 60_000, stuckAfterMs: 200 };
    expect(await reconcile(deps.store, app.id, options)).toEqual({
      checked: 2,
      fannedOut: 1,
      rescheduled: 1,
      complete: true,
    });
    await finished(lostMessage);
    await finished(lostFanOut);
    expect(receiver.received).toHaveLength(2);
    expect(await reconcile(deps.store, app.id, options)).toMatchObject({
      fannedOut: 0,
      rescheduled: 0,
    });
  });
});

describe('idempotency', () => {
  it('creates one event for the same key, even when requests race', async () => {
    const { call, endpoint, receiver } = await start();
    await endpoint('/once');
    const headers = { 'idempotency-key': randomUUID() };
    const answers = await Promise.all(
      Array.from({ length: 12 }, () =>
        call('POST', '/v1/events', { type: 'a.b', data: 1 }, headers),
      ),
    );
    expect(new Set(answers.map((a) => a.body.id)).size).toBe(1);
    expect(answers.filter((a) => a.status === 202)).toHaveLength(1);
    expect(answers.filter((a) => a.status === 200)).toHaveLength(11);
    await finished(answers[0]!.body.id);
    expect(receiver.received).toHaveLength(1);
    const other = await call('POST', '/v1/events', { type: 'a.b', data: 2 }, headers);
    expect(other).toMatchObject({ status: 409, body: { error: { code: 'idempotency_conflict' } } });
  });
});

describe('secrets', () => {
  it('keeps old receivers working while a secret is rotated', async () => {
    const { call, endpoint, receiver } = await start();
    const ep = await endpoint('/rotating');
    const rotated = await call('POST', `/v1/endpoints/${ep}/rotate-secret`);
    expect(rotated.body.secret).toMatch(/^whsec_/);
    expect((await call('POST', `/v1/endpoints/${ep}/rotate-secret`)).status).toBe(200);
    await finished((await call('POST', `/v1/endpoints/${ep}/test`)).body.id);
    expect(receiver.received[0]!.signatureOk).toBe(true); // the receiver still checks with the old one
    expect((await call('GET', `/v1/endpoints/${ep}/secret`)).body.secret).not.toBe(
      rotated.body.secret,
    );
  });
});

describe('API', () => {
  it('rejects bad requests with a reason', async () => {
    const { call } = await start();
    expect((await call('GET', '/v1/me', undefined, { authorization: 'Bearer nope' })).status).toBe(
      401,
    );
    expect((await call('GET', '/v1/nope')).status).toBe(404);
    expect((await call('DELETE', '/v1/events')).status).toBe(405);
    expect((await call('GET', '/health', undefined, { authorization: '' })).status).toBe(200);
    const bad = await call('POST', '/v1/events', { type: 'no spaces', data: 1 });
    expect(bad).toMatchObject({ status: 422, body: { error: { details: [{ path: 'type' }] } } });
    expect((await call('POST', '/v1/events', { type: 'a' })).status).toBe(422);
    expect(
      (await call('POST', '/v1/events', { type: 'a', data: 'x'.repeat(300_000) })).status,
    ).toBe(413);
    expect((await call('GET', '/v1/events?limit=1000')).status).toBe(422);
  });

  it('never shows one app the data of another', async () => {
    const { call, deps, endpoint } = await start({ behaviour: () => 500, retrySchedule: '0.1' });
    const ep = await endpoint('/mine');
    const { body } = await call('POST', '/v1/events', { type: 'a.b', data: 'secret' });
    await finished(body.id);
    const other = await deps.store.createApp('other');
    const headers = { authorization: `Bearer ${other.apiKey}` };
    expect((await call('GET', `/v1/events/${body.id}`, undefined, headers)).status).toBe(404);
    expect((await call('GET', `/v1/endpoints/${ep}`, undefined, headers)).status).toBe(404);
    expect((await call('GET', `/v1/endpoints/${ep}/secret`, undefined, headers)).status).toBe(404);
    expect(
      (await call('POST', `/v1/events/${body.id}/deliveries/${ep}/replay`, {}, headers)).status,
    ).toBe(409);
    expect((await call('GET', '/v1/events', undefined, headers)).body.items).toEqual([]);
  });

  it('lets a read-only key look, but not change anything or see secrets', async () => {
    const { app, call, deps, endpoint } = await start();
    const ep = await endpoint('/mine');
    const { body } = await call('POST', '/v1/events', { type: 'a.b', data: 1 });
    await finished(body.id);
    const headers = { authorization: `Bearer ${await deps.store.createKey(app.id, 'read')}` };
    const as = (method: string, path: string, content?: unknown) =>
      call(method, path, content, headers);
    expect((await as('GET', '/v1/me')).body.access).toBe('read');
    const readable = [
      'events',
      `events/${body.id}`,
      'deliveries/dead',
      'endpoints',
      `endpoints/${ep}`,
      'stats',
    ];
    for (const path of readable) {
      const answer = await as('GET', `/v1/${path}`);
      expect(answer.status, path).toBe(200);
      expect(JSON.stringify(answer.body)).not.toContain('whsec_');
    }
    const forbidden = [
      ['POST', 'events'],
      ['POST', `events/${body.id}/deliveries/${ep}/replay`],
      ['POST', 'deliveries/dead/replay'],
      ['POST', 'endpoints'],
      ['PATCH', `endpoints/${ep}`],
      ['DELETE', `endpoints/${ep}`],
      ['GET', `endpoints/${ep}/secret`],
      ['GET', `endpoints/${ep}/secret/`],
      ['POST', `endpoints/${ep}/rotate-secret`],
      ['POST', `endpoints/${ep}/test`],
    ] as const;
    for (const [method, path] of forbidden) {
      const answer = await as(method, `/v1/${path}`, method === 'GET' ? undefined : {});
      expect(answer.status, `${method} ${path}`).toBe(403);
    }
    expect(await deps.store.createKey('app_nope', 'read')).toBeUndefined();
  });

  it('pages through events, newest first', async () => {
    const { call } = await start();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++)
      ids.push((await call('POST', '/v1/events', { type: 'a', data: i })).body.id);
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await call('GET', `/v1/events?limit=2${cursor ? `&cursor=${cursor}` : ''}`);
      seen.push(...page.body.items.map((e: { id: string }) => e.id));
      cursor = page.body.cursor;
    } while (cursor);
    expect(seen).toEqual(ids.reverse());
  });
});

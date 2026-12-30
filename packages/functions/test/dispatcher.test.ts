import { marshall } from '@aws-sdk/util-dynamodb';
import type { Endpoint, Outgoing, StatsDelta, Store } from '@ross-hooks/core';
import type { DynamoDBStreamEvent } from 'aws-lambda';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Deps } from '../src/env.ts';
import { createDispatcher } from '../src/index.ts';

vi.spyOn(console, 'error').mockImplementation(() => {});

const at = '2026-12-24T10:00:00.000Z';
const event = (id: string) => ({ kind: 'event', id, appId: 'app', type: 'a.b', createdAt: at });
const delivery = (eventId: string, extra: object) => ({
  kind: 'delivery',
  appId: 'app',
  eventId,
  endpointId: 'ep',
  status: 'scheduled',
  seq: 1,
  nextAttemptAt: at,
  updatedAt: at,
  ...extra,
});
const stream = (...changes: { before?: object; after?: object }[]) =>
  ({
    Records: changes.map(({ before, after }, i) => ({
      dynamodb: {
        SequenceNumber: String(i + 1),
        ...(before && { OldImage: marshall(before) }),
        ...(after && { NewImage: marshall(after) }),
      },
    })),
  }) as unknown as DynamoDBStreamEvent;

let sent: Outgoing[];
let diagnosed: Outgoing[];
let stats: StatsDelta[];
let store: {
  [K in 'listEndpoints' | 'createDelivery' | 'setEndpointCount' | 'addStats']: ReturnType<
    typeof vi.fn
  >;
};
let deps: Deps;

beforeEach(() => {
  sent = [];
  diagnosed = [];
  stats = [];
  const endpoint = { id: 'ep', status: 'active', eventTypes: ['*'] } as Endpoint;
  store = {
    listEndpoints: vi.fn(async () => [endpoint]),
    createDelivery: vi.fn(async () => true),
    setEndpointCount: vi.fn(async () => {}),
    addStats: vi.fn(
      async (_app: string, _hour: string, delta: StatsDelta) => void stats.push(delta),
    ),
  };
  deps = {
    store: store as unknown as Store,
    deliveries: { send: async (messages) => void sent.push(...messages) },
    diagnoses: { send: async (messages) => void diagnosed.push(...messages) },
    now: () => Date.parse(at),
  } as Deps;
});

describe('dispatcher', () => {
  it('reads the endpoints once per batch, however many events it has', async () => {
    const batch = stream(...Array.from({ length: 30 }, (_, i) => ({ after: event(`e${i}`) })));
    expect(await createDispatcher(deps)(batch)).toEqual({ batchItemFailures: [] });
    expect(store.listEndpoints).toHaveBeenCalledTimes(1);
    expect(store.createDelivery).toHaveBeenCalledTimes(30);
  });

  it('marks each message with its app, so that a busy one does not delay the others', async () => {
    const batch = stream(
      { after: delivery('e1', { appId: 'busy' }) },
      { after: delivery('e2', { appId: 'quiet' }) },
    );
    await createDispatcher(deps)(batch);
    expect(sent.map(({ groupId }) => groupId)).toEqual(['busy', 'quiet']);
    expect(sent.map(({ body }) => (body as { appId: string }).appId)).toEqual(['busy', 'quiet']);
  });

  it('queues a delivery only when it was scheduled again', async () => {
    await createDispatcher(deps)(
      stream(
        { after: delivery('new', {}) },
        {
          before: delivery('retry', {}),
          after: delivery('retry', { seq: 2, nextAttemptAt: '2026-12-24T10:00:30.000Z' }),
        },
        { before: delivery('same', {}), after: delivery('same', { status: 'in_flight' }) },
        { before: delivery('gone', {}) },
      ),
    );
    expect(
      sent.map(({ body, delaySeconds }) => [(body as { eventId: string }).eventId, delaySeconds]),
    ).toEqual([
      ['new', 0],
      ['retry', 30],
    ]);
  });

  it('asks for a diagnosis when a delivery dies, once', async () => {
    const dead = delivery('e', { status: 'dead' });
    await createDispatcher(deps)(
      stream(
        { before: delivery('e', { status: 'in_flight' }), after: dead },
        { before: dead, after: dead },
      ),
    );
    expect(diagnosed).toEqual([
      { body: { appId: 'app', eventId: 'e', endpointId: 'ep' }, groupId: 'app' },
    ]);
  });

  it('reports the first record that failed and counts only what came before it', async () => {
    store.createDelivery.mockImplementation(async (e: { id: string }) => {
      if (e.id === 'e1' || e.id === 'e3') throw new Error('throttled');
      return true;
    });
    const batch = stream(...['e0', 'e1', 'e2', 'e3'].map((id) => ({ after: event(id) })));
    expect(await createDispatcher(deps)(batch)).toEqual({
      batchItemFailures: [{ itemIdentifier: '2' }],
    });
    expect(stats).toEqual([expect.objectContaining({ events: 1 })]);
  });

  it('retries the records whose messages the queue rejected', async () => {
    deps.deliveries.send = async () => {
      throw new Error('queue down');
    };
    const batch = stream({ after: event('e0') }, { after: delivery('d1', {}) });
    expect(await createDispatcher(deps)(batch)).toEqual({
      batchItemFailures: [{ itemIdentifier: '2' }],
    });
  });

  it('does not repeat a batch because a counter failed', async () => {
    vi.spyOn(console, 'warn').mockImplementationOnce(() => {});
    store.addStats.mockRejectedValue(new Error('throttled'));
    expect(await createDispatcher(deps)(stream({ after: event('e0') }))).toEqual({
      batchItemFailures: [],
    });
  });
});

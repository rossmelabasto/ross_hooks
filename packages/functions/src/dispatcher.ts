import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import {
  type Attempt,
  type Delivery,
  type DeliveryMessage,
  type DiagnoseMessage,
  delaySecondsUntil,
  type Endpoint,
  type HookEvent,
  hourOf,
  LATENCY_BUCKETS_MS,
  latencyBucket,
  matchesEventType,
  type Outgoing,
  type Queue,
  type StatsDelta,
} from '@ross-hooks/core';
import type { DynamoDBBatchResponse, DynamoDBRecord, DynamoDBStreamEvent } from 'aws-lambda';
import type { Deps } from './env.ts';
import { log } from './log.ts';

type Image = Record<string, unknown> & { kind?: string };

type StreamImage = NonNullable<DynamoDBRecord['dynamodb']>['NewImage'];

const read = (image: StreamImage): Image | undefined =>
  image ? (unmarshall(image as Record<string, AttributeValue>) as Image) : undefined;

const SQS_BATCH = 10;

interface Queued {
  /** Position in the batch of the record that asked for this message. */
  index: number;
  message: Outgoing;
}

/**
 * Turns changes in the table into queue messages. The API and the worker only write to
 * DynamoDB, so there is never a write that happened without its message (transactional outbox).
 */
export function createDispatcher(deps: Deps) {
  const { store, deliveries, diagnoses } = deps;

  async function fanOut(event: HookEvent, endpointsOf: (appId: string) => Promise<Endpoint[]>) {
    const targets = (await endpointsOf(event.appId)).filter((endpoint) =>
      event.targetEndpointId
        ? endpoint.id === event.targetEndpointId
        : endpoint.status === 'active' && matchesEventType(endpoint.eventTypes, event.type),
    );
    await Promise.all(targets.map((endpoint) => store.createDelivery(event, endpoint.id)));
    await store.setEndpointCount(event.id, targets.length);
  }

  return async (batch: DynamoDBStreamEvent): Promise<DynamoDBBatchResponse> => {
    const records = batch.Records.map((record) => ({
      after: read(record.dynamodb?.NewImage),
      before: read(record.dynamodb?.OldImage),
      sequence: record.dynamodb!.SequenceNumber!,
    }));
    const failed = new Set<number>();
    const fail = (index: number, error: unknown) => {
      const { pk, sk } = records[index]!.after ?? {};
      log('error', 'dispatch failed', { pk, sk, error: String(error) });
      failed.add(index);
    };

    const endpointCache = new Map<string, Promise<Endpoint[]>>();
    const endpointsOf = (appId: string) => {
      const cached = endpointCache.get(appId) ?? store.listEndpoints(appId);
      endpointCache.set(appId, cached);
      return cached;
    };

    const toDeliver: Queued[] = [];
    const toDiagnose: Queued[] = [];
    const fanOuts: Promise<void>[] = [];
    records.forEach(({ after, before }, index) => {
      if (after?.kind === 'event' && !before) {
        const event = after as unknown as HookEvent;
        fanOuts.push(fanOut(event, endpointsOf).catch((error) => fail(index, error)));
      }
      if (after?.kind !== 'delivery') return;
      const now = after as unknown as Delivery;
      const was = before as unknown as Delivery | undefined;
      const ref = { eventId: now.eventId, endpointId: now.endpointId };
      if (now.status === 'scheduled' && now.seq !== was?.seq) {
        const notBefore = Date.parse(now.nextAttemptAt);
        const body: DeliveryMessage = { ...ref, seq: now.seq, notBefore };
        const delaySeconds = delaySecondsUntil(notBefore, deps.now());
        toDeliver.push({ index, message: { body, delaySeconds } });
      }
      if (now.status === 'dead' && was?.status !== 'dead') {
        const body: DiagnoseMessage = { appId: now.appId, ...ref };
        toDiagnose.push({ index, message: { body } });
      }
    });

    const sendAll = (queue: Queue, queued: Queued[]) =>
      chunks(queued, SQS_BATCH).map((chunk) =>
        queue.send(chunk.map(({ message }) => message)).catch((error) => {
          for (const { index } of chunk) fail(index, error);
        }),
      );
    // Safe to run at once: messages carry their own seq, so their order does not matter.
    await Promise.all([
      ...fanOuts,
      ...sendAll(deliveries, toDeliver),
      ...sendAll(diagnoses, toDiagnose),
    ]);

    // Lambda retries everything from the first failure on, including what worked: that is
    // harmless, because writes are conditional and repeated messages are recognised as stale.
    const firstFailed = failed.size > 0 ? Math.min(...failed) : records.length;
    await saveStats(records.slice(0, firstFailed));
    const failure = records[firstFailed];
    return { batchItemFailures: failure ? [{ itemIdentifier: failure.sequence }] : [] };
  };

  async function saveStats(done: { after?: Image; before?: Image }[]) {
    const stats = new Map<string, { appId: string; hour: string; delta: Required<StatsDelta> }>();
    const deltaFor = (appId: string, at: string) => {
      const hour = hourOf(at);
      const key = `${appId}|${hour}`;
      const entry = stats.get(key) ?? { appId, hour, delta: emptyDelta() };
      stats.set(key, entry);
      return entry.delta;
    };
    for (const { after, before } of done) {
      if (after?.kind === 'event' && !before) {
        const event = after as unknown as HookEvent;
        deltaFor(event.appId, event.createdAt).events++;
      }
      if (after?.kind === 'attempt' && !before) {
        const attempt = after as unknown as Attempt;
        const delta = deltaFor(attempt.appId, attempt.startedAt);
        delta.attempts++;
        if (attempt.outcome !== 'success') delta.failedAttempts++;
        delta.latency[latencyBucket(attempt.durationMs)]!++;
      }
      if (after?.kind === 'delivery' && before && before.status !== after.status) {
        const { appId, updatedAt, status } = after as unknown as Delivery;
        if (status === 'delivered' || status === 'dead') deltaFor(appId, updatedAt)[status]++;
      }
    }
    // Never fatal: failing here would repeat the whole batch just for a counter.
    const writes = [...stats.values()].map((s) => store.addStats(s.appId, s.hour, s.delta));
    for (const result of await Promise.allSettled(writes)) {
      if (result.status === 'rejected') {
        log('warn', 'stats not saved', { error: String(result.reason) });
      }
    }
  }
}

const emptyDelta = (): Required<StatsDelta> => ({
  events: 0,
  delivered: 0,
  dead: 0,
  attempts: 0,
  failedAttempts: 0,
  latency: Array<number>(LATENCY_BUCKETS_MS.length + 1).fill(0),
});

function chunks<T>(items: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) =>
    items.slice(i * size, (i + 1) * size),
  );
}

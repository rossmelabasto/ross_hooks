import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import {
  type Attempt,
  type Delivery,
  type DeliveryMessage,
  type DiagnoseMessage,
  delaySecondsUntil,
  type HookEvent,
  hourOf,
  LATENCY_BUCKETS_MS,
  latencyBucket,
  matchesEventType,
  type StatsDelta,
} from '@ross-hooks/core';
import type { DynamoDBBatchResponse, DynamoDBRecord, DynamoDBStreamEvent } from 'aws-lambda';
import type { Deps } from './env.ts';
import { log } from './log.ts';

type Image = Record<string, unknown> & { kind?: string };

type StreamImage = NonNullable<DynamoDBRecord['dynamodb']>['NewImage'];

const read = (image: StreamImage): Image | undefined =>
  image ? (unmarshall(image as Record<string, AttributeValue>) as Image) : undefined;

/**
 * Turns changes in the table into queue messages. The API and the worker only write to
 * DynamoDB, so there is never a write that happened without its message (transactional outbox).
 */
export function createDispatcher(deps: Deps) {
  const { store, deliveries, diagnoses } = deps;

  async function fanOut(event: HookEvent) {
    const endpoints = await store.listEndpoints(event.appId);
    const targets = endpoints.filter((endpoint) =>
      event.targetEndpointId
        ? endpoint.id === event.targetEndpointId
        : endpoint.status === 'active' && matchesEventType(endpoint.eventTypes, event.type),
    );
    await Promise.all(targets.map((endpoint) => store.createDelivery(event, endpoint.id)));
    await store.setEndpointCount(event.id, targets.length);
  }

  async function handle(before: Image | undefined, after: Image) {
    if (after.kind === 'event' && !before) await fanOut(after as unknown as HookEvent);
    if (after.kind !== 'delivery') return;

    const now = after as unknown as Delivery;
    const was = before as unknown as Delivery | undefined;
    const ref = { eventId: now.eventId, endpointId: now.endpointId };
    if (now.status === 'scheduled' && now.seq !== was?.seq) {
      const notBefore = Date.parse(now.nextAttemptAt);
      const body: DeliveryMessage = { ...ref, seq: now.seq, notBefore };
      await deliveries.send([{ body, delaySeconds: delaySecondsUntil(notBefore, deps.now()) }]);
    }
    if (now.status === 'dead' && was?.status !== 'dead') {
      const body: DiagnoseMessage = { appId: now.appId, ...ref };
      await diagnoses.send([{ body }]);
    }
  }

  return async (batch: DynamoDBStreamEvent): Promise<DynamoDBBatchResponse> => {
    const stats = new Map<string, { appId: string; hour: string; delta: Required<StatsDelta> }>();
    const count = (appId: string, at: string, add: (delta: Required<StatsDelta>) => void) => {
      const hour = hourOf(at);
      const key = `${appId}|${hour}`;
      let entry = stats.get(key);
      if (!entry) {
        const latency = Array<number>(LATENCY_BUCKETS_MS.length + 1).fill(0);
        const delta = { events: 0, delivered: 0, dead: 0, attempts: 0, failedAttempts: 0, latency };
        entry = { appId, hour, delta };
        stats.set(key, entry);
      }
      add(entry.delta);
    };

    let failed: string | undefined;
    for (const record of batch.Records) {
      const after = read(record.dynamodb?.NewImage);
      const before = read(record.dynamodb?.OldImage);
      if (!after) continue; // expired or deleted
      try {
        await handle(before, after);
      } catch (error) {
        log('error', 'dispatch failed', { pk: after.pk, sk: after.sk, error: String(error) });
        // Lambda retries from this record on. Everything above is safe to repeat.
        failed = record.dynamodb?.SequenceNumber;
        break;
      }
      if (after.kind === 'event' && !before) {
        const event = after as unknown as HookEvent;
        count(event.appId, event.createdAt, (delta) => {
          delta.events++;
        });
      }
      if (after.kind === 'attempt' && !before) {
        const attempt = after as unknown as Attempt;
        count(attempt.appId, attempt.startedAt, (delta) => {
          delta.attempts++;
          if (attempt.outcome !== 'success') delta.failedAttempts++;
          delta.latency[latencyBucket(attempt.durationMs)]!++;
        });
      }
      if (after.kind === 'delivery' && before && before.status !== after.status) {
        const { appId, updatedAt, status } = after as unknown as Delivery;
        if (status === 'delivered' || status === 'dead') {
          count(appId, updatedAt, (delta) => {
            delta[status]++;
          });
        }
      }
    }

    // Last, and never fatal: failing here would repeat the whole batch just for a counter.
    const writes = [...stats.values()].map((s) => store.addStats(s.appId, s.hour, s.delta));
    for (const result of await Promise.allSettled(writes)) {
      if (result.status === 'rejected') {
        log('warn', 'stats not saved', { error: String(result.reason) });
      }
    }
    return { batchItemFailures: failed ? [{ itemIdentifier: failed }] : [] };
  };
}

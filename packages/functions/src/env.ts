import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { SQSClient } from '@aws-sdk/client-sqs';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { DEFAULT_RETRY_SCHEDULE, type Queue, SqsQueue, Store } from '@ross-hooks/core';

export interface Deps {
  store: Store;
  deliveries: Queue;
  diagnoses: Queue;
  config: {
    retrySchedule: readonly number[];
    timeoutMs: number;
    leaseMs: number;
    disableAfter: number;
    allowPrivateTargets: boolean;
  };
  now: () => number;
}

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`missing environment variable ${name}`);
  return value;
};

export function depsFromEnv(): Deps {
  const db = DynamoDBDocumentClient.from(
    new DynamoDBClient({ endpoint: process.env.DYNAMODB_ENDPOINT }),
    { marshallOptions: { removeUndefinedValues: true } },
  );
  const sqs = new SQSClient({ endpoint: process.env.SQS_ENDPOINT });
  // Each function only gets the queues it uses, so a missing one fails when it is needed.
  const queue = (name: string): Queue => ({
    send: (messages) => new SqsQueue(sqs, required(name)).send(messages),
  });
  const timeoutMs = Number(process.env.DELIVERY_TIMEOUT_MS ?? 10_000);
  return {
    store: new Store(db, required('TABLE_NAME')),
    deliveries: queue('DELIVERIES_QUEUE_URL'),
    diagnoses: queue('DIAGNOSES_QUEUE_URL'),
    config: {
      retrySchedule:
        process.env.RETRY_SCHEDULE_SECONDS?.split(',').map(Number) ?? DEFAULT_RETRY_SCHEDULE,
      timeoutMs,
      // Longer than any request can take, shorter than the queue's visibility timeout.
      leaseMs: Number(process.env.LEASE_MS ?? timeoutMs + 15_000),
      disableAfter: Number(process.env.DISABLE_AFTER ?? 10),
      allowPrivateTargets: process.env.ALLOW_PRIVATE_TARGETS === 'true',
    },
    now: Date.now,
  };
}

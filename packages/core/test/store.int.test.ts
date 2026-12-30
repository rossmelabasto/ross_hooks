import { CreateTableCommand, DeleteTableCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Attempt, type Delivery, Store, tableDefinition } from '../src/index.ts';

const TableName = `test-store-${crypto.randomUUID().slice(0, 8)}`;
const LEASE_MS = 25_000;
let client: DynamoDBClient;
let store: Store;
let now = Date.parse('2026-12-24T10:00:00Z');
let ref: { eventId: string; endpointId: string; seq: number };
let appId: string;

beforeAll(async () => {
  client = new DynamoDBClient({
    endpoint: process.env.DYNAMODB_ENDPOINT ?? 'http://127.0.0.1:18000',
    region: 'us-east-1',
    credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
  });
  await client.send(new CreateTableCommand(tableDefinition(TableName)));
  const db = DynamoDBDocumentClient.from(client, {
    marshallOptions: { removeUndefinedValues: true },
  });
  store = new Store(db, TableName, () => now);
  appId = (await store.createApp('test')).app.id;
});
afterAll(async () => {
  await client.send(new DeleteTableCommand({ TableName }));
  client.destroy();
});
beforeEach(async () => {
  const result = await store.publish(appId, { type: 'a.b', data: 1 });
  if (result.kind === 'conflict') throw new Error('unexpected conflict');
  await store.createDelivery(result.event, 'ep');
  ref = { eventId: result.event.id, endpointId: 'ep', seq: 1 };
});

const claimed = async (token: string): Promise<Delivery> => {
  const result = await store.claim(ref, LEASE_MS, token);
  if (result.kind !== 'claimed') throw new Error(`expected a claim, got ${result.kind}`);
  return result.delivery;
};
const attempt = (statusCode: number): Attempt => ({
  appId,
  eventId: ref.eventId,
  endpointId: 'ep',
  n: 1,
  startedAt: new Date(now).toISOString(),
  durationMs: 10,
  outcome: statusCode === 200 ? 'success' : 'retryable',
  statusCode,
});
const current = async () => (await store.getEventDetail(appId, ref.eventId))!;

describe('lease', () => {
  it('belongs to one worker until it expires', async () => {
    await claimed('a');
    expect(await store.claim(ref, LEASE_MS, 'b')).toEqual({ kind: 'busy' });
    now += LEASE_MS + 1;
    expect((await claimed('b')).leaseToken).toBe('b');
  });

  it('discards the result of a slow worker that lost its lease', async () => {
    const slow = await claimed('slow');
    now += LEASE_MS + 1;
    const fast = await claimed('fast');
    // Before the fast one saves, only the token tells them apart: status and seq still match.
    expect(await store.finish(slow, attempt(500), { action: 'retry', delayMs: 1000 })).toBe(false);
    expect(await store.finish(fast, attempt(200), { action: 'complete' })).toBe(true);
    const { deliveries, attempts } = await current();
    expect(deliveries[0]).toMatchObject({ status: 'delivered', seq: 1, totalAttempts: 1 });
    expect(attempts.map((a) => a.statusCode)).toEqual([200]);
  });

  it('ignores messages from before the last reschedule, and finished deliveries', async () => {
    await store.finish(await claimed('a'), attempt(500), { action: 'retry', delayMs: 1000 });
    expect(await store.claim(ref, LEASE_MS, 'b')).toEqual({ kind: 'stale' });
    ref.seq = 2;
    await store.finish(await claimed('b'), attempt(200), { action: 'complete' });
    expect(await store.claim(ref, LEASE_MS, 'c')).toEqual({ kind: 'stale' });
  });
});

it('accepts an idempotency key again after a day', async () => {
  const publish = () => store.publish(appId, { type: 'a.b', data: 1, idempotencyKey: 'daily' });
  const first = await publish();
  expect(await publish()).toEqual({ ...first, kind: 'duplicate' });
  now += 24 * 60 * 60 * 1000 + 1000;
  expect((await publish()).kind).toBe('created');
});

describe('list of apps', () => {
  it('has new apps, and old ones once they are indexed', async () => {
    const ids = async () => {
      const found: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await store.listApps(1, cursor);
        found.push(...page.items.map((app) => app.id));
        cursor = page.cursor;
      } while (cursor);
      return found.sort();
    };
    const { app } = await store.createApp('second');
    expect(await ids()).toEqual([appId, app.id].sort());

    const old = { pk: 'APP#app_old', sk: 'META', kind: 'app', id: 'app_old', name: 'old' };
    await DynamoDBDocumentClient.from(client).send(new PutCommand({ TableName, Item: old }));
    expect(await ids()).not.toContain('app_old');
    expect(await store.indexApp('app_old')).toBe(true);
    expect(await ids()).toContain('app_old');
    expect(await store.indexApp('app_missing')).toBe(false);
    expect(await ids()).toHaveLength(3);
  });
});

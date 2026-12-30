import { CreateTableCommand, DeleteTableCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { Store, tableDefinition } from '@ross-hooks/core';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { checkHeartbeats, receiveBeat, runDemo } from '../src/index.ts';

const TableName = `test-heartbeats-${crypto.randomUUID().slice(0, 8)}`;
const MINUTE = 60_000;
const daily = { everyMinutes: 1440, graceMinutes: 60 };
let client: DynamoDBClient;
let store: Store;
let now = Date.parse('2026-12-24T03:00:00Z');
let appId: string;

beforeAll(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  client = new DynamoDBClient({
    endpoint: process.env.DYNAMODB_ENDPOINT ?? 'http://127.0.0.1:18000',
    region: 'us-east-1',
    credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
  });
  await client.send(new CreateTableCommand(tableDefinition(TableName)));
  const marshallOptions = { removeUndefinedValues: true };
  store = new Store(DynamoDBDocumentClient.from(client, { marshallOptions }), TableName, () => now);
});
afterAll(async () => {
  await client.send(new DeleteTableCommand({ TableName }));
  client.destroy();
});
beforeEach(async () => {
  // Far enough for whatever the previous test left to be late, and so easy to find.
  now += 10 * 1440 * MINUTE;
  for (const { appId: app, name } of await store.lateHeartbeats(50)) {
    await store.deleteHeartbeat(app, name);
  }
  appId = (await store.createApp('test')).app.id;
});

const published = async () =>
  (await store.listEvents(appId, 100)).items.map((event) => event.type).reverse();
const status = async () => (await store.getHeartbeat(appId, 'backup'))?.status;

it('says nothing while the job reports on time', async () => {
  for (let day = 0; day < 3; day++) {
    await receiveBeat(store, appId, 'backup', daily);
    now += 1440 * MINUTE;
    expect(await checkHeartbeats(store)).toBe(0);
  }
  now += 59 * MINUTE;
  expect(await checkHeartbeats(store)).toBe(0);
  expect(await published()).toEqual([]);
});

it('warns once when it goes silent, and once when it is back', async () => {
  await receiveBeat(store, appId, 'backup', daily);
  now += 1501 * MINUTE;
  expect(await checkHeartbeats(store)).toBe(1);
  now += 3000 * MINUTE;
  expect(await checkHeartbeats(store)).toBe(0);
  expect(await status()).toBe('down');
  expect(await published()).toEqual(['heartbeat.missed']);

  await receiveBeat(store, appId, 'backup', daily);
  await receiveBeat(store, appId, 'backup', daily);
  expect(await status()).toBe('up');
  expect(await published()).toEqual(['heartbeat.missed', 'heartbeat.recovered']);

  now += 1501 * MINUTE;
  expect(await checkHeartbeats(store)).toBe(1);
  expect(await published()).toHaveLength(3);
});

it('warns once even if the check dies before saving that it did', async () => {
  await receiveBeat(store, appId, 'backup', daily);
  now += 1501 * MINUTE;
  vi.spyOn(store, 'markDown').mockRejectedValueOnce(new Error('died'));
  await expect(checkHeartbeats(store)).rejects.toThrow('died');
  expect(await checkHeartbeats(store)).toBe(1);
  expect(await published()).toEqual(['heartbeat.missed']);
});

it('does not mark as down a job that reported during the check', async () => {
  await receiveBeat(store, appId, 'backup', daily);
  const old = (await store.getHeartbeat(appId, 'backup'))!;
  now += 1501 * MINUTE;
  await receiveBeat(store, appId, 'backup', daily);
  expect(await store.markDown(old)).toBe(false);
  expect(await status()).toBe('up');
});

it('goes through more late jobs than fit in a page', async () => {
  await Promise.all(Array.from({ length: 60 }, (_, i) => store.beat(appId, `job-${i}`, daily)));
  now += 1501 * MINUTE;
  expect(await checkHeartbeats(store)).toBe(60);
});

it('gives the demo a job that is always on time', async () => {
  await runDemo(store, appId);
  now += 20 * MINUTE;
  await runDemo(store, appId);
  now += 11 * MINUTE;
  await checkHeartbeats(store);
  expect(await store.getHeartbeat(appId, 'inventory-sync')).toMatchObject({ status: 'up' });
});

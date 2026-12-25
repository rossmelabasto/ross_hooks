import { type ChildProcess, spawn } from 'node:child_process';
import { newId } from '@ross-hooks/core';
import type { Pool } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pollStream } from '../../../tools/src/runtime/index.ts';
import { startHarness, until } from '../../../tools/test/harness.ts';
import { applyBatch, createTables, redrive } from '../src/apply.ts';
import { startConsumer } from '../src/consumer.ts';
import { lag } from '../src/lag.ts';
import { BROKER, localKafka } from '../src/local.ts';
import { type Reader, readOrder, readOrderV3 } from '../src/orders.ts';
import { schemaRegistry } from '../src/registry.ts';
import { createKafkaSink } from '../src/sink.ts';

const STATUSES = ['created', 'paid', 'shipped', 'delivered'];

let local: Awaited<ReturnType<typeof localKafka>>;
let cleanups: (() => Promise<unknown>)[];
beforeEach(async () => {
  local = await localKafka();
  cleanups = [];
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.reverse()) await cleanup();
  await local.destroy();
});

const orderEvent = (order: number, step: number, data: object = {}) => {
  const id = newId('evt');
  const orderId = `order-${order}`;
  const type = `order.${STATUSES[step]}`;
  const value = JSON.stringify({
    id,
    type,
    data: { orderId, amount: 100, currency: 'usd', ...data },
  });
  return { key: orderId, value };
};
/** Every step of every order, with the steps of each order in sequence. */
const orderEvents = (orders: number) =>
  STATUSES.flatMap((_, step) => Array.from({ length: orders }, (_, i) => orderEvent(i, step)));
const publish = (messages: { key: string; value: string }[]) =>
  local.producer.send({ topic: local.topic, messages });

const consume = async (group: string, pool: Pool, read: Reader = readOrder) => {
  const { topic } = local;
  const consumer = await startConsumer({
    broker: BROKER,
    topic,
    group: `${topic}-${group}`,
    pool,
    read,
  });
  cleanups.push(consumer.stop);
  return consumer;
};
const drained = (pool: Pool, ms?: number) =>
  until(
    'nothing is pending',
    async () => {
      const pending = Object.values(await lag(local.admin, pool, local.topic));
      return pending.every((records) => records === 0);
    },
    ms,
  );
const results = async (pool: Pool) =>
  (await pool.query('select status, events, count(*)::int as orders from orders group by 1, 2'))
    .rows;

it('receives what ross_hooks accepts, once, without touching its webhooks', async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  const system = await startHarness();
  cleanups.push(system.stop);
  await system.endpoint('/webhook');
  const sink = createKafkaSink(
    local.producer,
    local.topic,
    (data) => (data as { orderId?: string }).orderId,
  );
  let repeated = 0;
  const reader = pollStream(system.resources.streamArn, async (batch) => {
    // Lambda repeats a batch when it dies before answering.
    if (repeated++ < 3) await sink(batch);
    return sink(batch);
  });
  cleanups.push(reader.stop);
  const { pool } = await local.database('orders');
  await consume('orders', pool);

  for (const status of STATUSES) {
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        system.call('POST', '/v1/events', {
          type: `order.${status}`,
          data: { orderId: `o${i}`, amount: 100, currency: 'usd' },
        }),
      ),
    );
  }
  await system.call('POST', '/v1/events', { type: 'invoice.paid', data: {} });
  await until('all events are applied', async () => {
    return (await pool.query('select from applied_events')).rowCount === 40;
  });
  await drained(pool);
  expect(await results(pool)).toEqual([{ status: 'delivered', events: 4, orders: 10 }]);
  expect((await pool.query('select from dead_letters')).rowCount).toBe(0);
  await until('the webhooks arrive too', async () => system.receiver.received.length === 41);
});

it('counts every event once when a consumer is killed in the middle', async () => {
  const ORDERS = 2000;
  const { pool, url } = await local.database('orders');
  await createTables(pool);
  await publish(orderEvents(ORDERS));

  const start = () => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'examples/kafka/src/main.ts'], {
      env: {
        ...process.env,
        KAFKA_BROKER: BROKER,
        KAFKA_TOPIC: local.topic,
        KAFKA_GROUP: local.topic,
        DATABASE_URL: url,
        SESSION_TIMEOUT_MS: '6000',
      },
      stdio: 'ignore',
    });
    cleanups.push(() => kill(child));
    return child;
  };
  const kill = (child: ChildProcess) =>
    new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      child.once('exit', () => resolve());
      child.kill('SIGKILL');
    });
  const applied = async () => (await pool.query('select from applied_events')).rowCount!;

  const total = ORDERS * STATUSES.length;
  const victim = start();
  await until('the first one is working', async () => (await applied()) > 200);
  start();
  await kill(victim);
  const atDeath = await applied();
  expect(atDeath).toBeLessThan(total);

  await drained(pool, 35_000);
  expect(await results(pool)).toEqual([{ status: 'delivered', events: 4, orders: ORDERS }]);
  console.info(JSON.stringify({ total, atDeath }));
}, 60_000);

describe('applying a batch', () => {
  const batchOf = (events: { value: string }[], from = 0) => ({
    topic: 'topic',
    partition: 0,
    records: events.map(({ value }, i) => ({
      offset: String(from + i),
      value: Buffer.from(value),
    })),
  });

  it('counts once when two consumers believe they own the partition', async () => {
    const { pool } = await local.database('zombie');
    await createTables(pool);
    const events = orderEvents(10);
    await Promise.all([
      applyBatch(pool, batchOf(events.slice(0, 30)), readOrder),
      applyBatch(pool, batchOf(events.slice(0, 20)), readOrder),
      applyBatch(pool, batchOf(events.slice(0, 30)), readOrder),
    ]);
    // A slow one comes back with some new records, and later with only old ones.
    await applyBatch(pool, batchOf(events.slice(10), 10), readOrder);
    await applyBatch(pool, batchOf(events.slice(0, 20)), readOrder);
    expect(await results(pool)).toEqual([{ status: 'delivered', events: 4, orders: 10 }]);
    expect((await pool.query('select next_offset from progress')).rows).toEqual([
      { next_offset: '40' },
    ]);
  });

  it('counts an event that arrives late without going back to its status', async () => {
    const { pool } = await local.database('late');
    await createTables(pool);
    const [created, paid, shipped] = [0, 1, 2].map((step) => orderEvent(1, step));
    await applyBatch(pool, batchOf([created!, shipped!, paid!, paid!]), readOrder);
    expect(await results(pool)).toEqual([{ status: 'shipped', events: 3, orders: 1 }]);
  });

  it('leaves nothing behind when it fails halfway', async () => {
    const { pool } = await local.database('half');
    await createTables(pool);
    await pool.query(`alter table orders add check (order_id <> 'order-7')`);
    await expect(applyBatch(pool, batchOf(orderEvents(10)), readOrder)).rejects.toThrow('check');
    expect(await results(pool)).toEqual([]);
    expect((await pool.query('select from progress')).rowCount).toBe(0);
  });
});

it('sets aside what it cannot read and goes on', async () => {
  const { pool } = await local.database('orders');
  const poison = [
    'not json',
    '\0',
    '{"id":"evt_1","type":"order.paid","data":{"orderId":"\\u0000","amount":1,"currency":"usd"}}',
    '{"id":"evt_2","type":"order.paid","data":{"orderId":"o","amount":1.5,"currency":"usd"}}',
    '',
  ];
  await publish(poison.map((value) => ({ key: 'order-0', value })));
  await publish(orderEvents(5));
  await consume('orders', pool);
  await drained(pool);
  expect(await results(pool)).toEqual([{ status: 'delivered', events: 4, orders: 5 }]);
  const { rows } = await pool.query('select value from dead_letters order by record_offset');
  expect(rows.map((row) => row.value.toString())).toEqual(poison);
});

it('builds a new result from the whole history, next to the old one', async () => {
  const first = await local.database('first');
  await publish(orderEvents(50));
  await consume('first', first.pool);
  await drained(first.pool);

  const second = await local.database('second');
  await consume('second', second.pool);
  await drained(second.pool);
  expect(await results(second.pool)).toEqual([{ status: 'delivered', events: 4, orders: 50 }]);
  expect(await results(first.pool)).toEqual(await results(second.pool));
});

describe('schema changes', () => {
  const registry = schemaRegistry(process.env.SCHEMA_REGISTRY ?? 'http://127.0.0.1:18081');

  it('lets a compatible change in and stops one that would break a consumer', async () => {
    const subject = `${local.topic}-order`;
    await registry.requireCompatibility(subject);
    expect((await registry.register(subject, 'order.v1.json')).status).toBe(200);
    expect((await registry.register(subject, 'order.v2.json')).status).toBe(200);
    expect(await registry.register(subject, 'order.v3-breaking.json')).toMatchObject({
      status: 409,
      message: expect.stringContaining('/properties/amount'),
    });
  });

  it('survives a breaking change that was published anyway', async () => {
    const { pool } = await local.database('orders');
    const v2 = { coupon: 'XMAS' };
    const v3 = { amount: { value: 250, currency: 'usd' }, currency: undefined };
    await publish([
      orderEvent(1, 0),
      orderEvent(1, 1, v2),
      orderEvent(1, 2, v3),
      orderEvent(2, 0, v2),
    ]);
    const old = await consume('orders', pool);
    await drained(pool);
    const orders = async () =>
      (await pool.query('select order_id, status, amount::int from orders order by 1')).rows;
    expect(await orders()).toEqual([
      { order_id: 'order-1', status: 'paid', amount: 100 },
      { order_id: 'order-2', status: 'created', amount: 100 },
    ]);
    await old.stop();

    expect(await redrive(pool, readOrder)).toEqual({ applied: 0, left: 1 });
    expect(await redrive(pool, readOrderV3)).toEqual({ applied: 1, left: 0 });
    expect(await orders()).toEqual([
      { order_id: 'order-1', status: 'shipped', amount: 250 },
      { order_id: 'order-2', status: 'created', amount: 100 },
    ]);
    // The new consumer reads the whole topic, old shape included.
    const again = await local.database('again');
    await consume('again', again.pool, readOrderV3);
    await drained(again.pool);
    expect((await again.pool.query('select from applied_events')).rowCount).toBe(4);
    expect((await again.pool.query('select from dead_letters')).rowCount).toBe(0);
  });
});

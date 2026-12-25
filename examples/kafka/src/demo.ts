import { pollStream } from '../../../tools/src/runtime/index.ts';
import { startHarness, until } from '../../../tools/test/harness.ts';
import { startConsumer } from './consumer.ts';
import { lag } from './lag.ts';
import { BROKER, localKafka } from './local.ts';
import { readOrder } from './orders.ts';
import { createKafkaSink } from './sink.ts';

const say = console.info;
console.info = () => {}; // ross_hooks logs every attempt

const system = await startHarness();
await system.endpoint('/webhook');
const local = await localKafka();
const { topic } = local;
const reader = pollStream(
  system.resources.streamArn,
  createKafkaSink(local.producer, topic, (data) => (data as { orderId?: string } | null)?.orderId),
);

const publish = (status: string, order: number, amount: unknown = 1000 * order) =>
  system.call('POST', '/v1/events', {
    type: `order.${status}`,
    data: { orderId: `order-${order}`, amount, currency: 'usd' },
  });
for (const status of ['created', 'paid', 'shipped']) {
  for (const order of [1, 2, 3]) await publish(status, order);
}
await publish('paid', 4, 'a lot');
await until('the topic has every event', async () => {
  const ends = await local.admin.fetchTopicOffsets(topic);
  return ends.reduce((sum, { high }) => sum + Number(high), 0) === 10;
});
say('10 events accepted by ross_hooks, copied to Kafka from the stream of its table.');

for (const group of ['orders', 'orders-rebuilt']) {
  const { pool } = await local.database(group.replace('-', '_'));
  const consumer = await startConsumer({
    broker: BROKER,
    topic,
    group: `${topic}-${group}`,
    pool,
    read: readOrder,
  });
  await until('the consumer is up to date', async () =>
    Object.values(await lag(local.admin, pool, topic)).every((records) => records === 0),
  );
  say(`\nConsumer group "${group}", reading from the beginning:`);
  console.table((await pool.query('select * from orders order by order_id')).rows);
  const { rows } = await pool.query(
    `select partition, record_offset, convert_from(value, 'UTF8')::json->'data' as data from dead_letters`,
  );
  say('Set aside because the amount is not a number:', JSON.stringify(rows[0]));
  await consumer.stop();
}

await reader.stop();
await system.stop();
await local.destroy();
process.exit(0);

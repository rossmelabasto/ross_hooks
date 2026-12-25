import { spawn } from 'node:child_process';
import {
  CreateQueueCommand,
  DeleteMessageBatchCommand,
  type Message,
  ReceiveMessageCommand,
  SendMessageBatchCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import { KafkaJS } from '@confluentinc/kafka-javascript';
import { newId } from '@ross-hooks/core';
import { pollStream, useLocalAws } from '../../../tools/src/runtime/index.ts';
import { startHarness } from '../../../tools/test/harness.ts';
import { createTables } from './apply.ts';
import { startConsumer } from './consumer.ts';
import { lag } from './lag.ts';
import { BROKER, localKafka } from './local.ts';
import { readOrder } from './orders.ts';
import { createKafkaSink } from './sink.ts';

/**
 * The numbers of docs/kafka-vs-sqs.md. Run it with `pnpm kafka:bench`. SQS is ElasticMQ here and
 * Kafka is one Redpanda broker that does not wait for the disk, so throughput is not compared.
 */
const EVENTS = 2000;
const KEYS = 10;
const WORKERS = 4;

useLocalAws();
console.info = () => {}; // one log line per attempt of ross_hooks would hide the results
const report = (title: string, result: object) =>
  process.stdout.write(`${title}: ${JSON.stringify(result)}\n`);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const waitFor = async (check: () => boolean | Promise<boolean>) => {
  while (!(await check())) await sleep(20);
};

interface Job {
  key: string;
  n: number;
}
const jobs: Job[] = Array.from({ length: EVENTS }, (_, i) => ({
  key: `key-${i % KEYS}`,
  n: Math.floor(i / KEYS),
}));

/** Work that takes 0 to 4 ms, and counts the events that arrive after a newer one of their key. */
function worker() {
  const latest = new Map<string, number>();
  const result = { handled: 0, outOfOrder: 0 };
  const handle = async ({ key, n }: Job) => {
    await sleep(Math.random() * 4);
    result.handled++;
    if (n < (latest.get(key) ?? -1)) result.outOfOrder++;
    else latest.set(key, n);
  };
  return { result, handle };
}

const sqs = new SQSClient({ endpoint: process.env.SQS_ENDPOINT });
async function queueOf(sent: Job[], fifo: boolean) {
  const { QueueUrl } = await sqs.send(
    new CreateQueueCommand({
      QueueName: `bench-${crypto.randomUUID()}${fifo ? '.fifo' : ''}`,
      Attributes: { VisibilityTimeout: '30', ...(fifo && { FifoQueue: 'true' }) },
    }),
  );
  for (let i = 0; i < sent.length; i += 10) {
    await sqs.send(
      new SendMessageBatchCommand({
        QueueUrl,
        Entries: sent.slice(i, i + 10).map((job, index) => ({
          Id: String(index),
          MessageBody: JSON.stringify(job),
          ...(fifo && { MessageGroupId: job.key, MessageDeduplicationId: `${job.key}-${job.n}` }),
        })),
      }),
    );
  }
  let stopped = false;
  const loop = async (handle: (messages: Message[]) => Promise<Message[]>) => {
    while (!stopped) {
      const { Messages = [] } = await sqs.send(
        new ReceiveMessageCommand({ QueueUrl, MaxNumberOfMessages: 10, WaitTimeSeconds: 1 }),
      );
      const done = await handle(Messages);
      if (done.length === 0) continue;
      await sqs.send(
        new DeleteMessageBatchCommand({
          QueueUrl,
          Entries: done.map((m, i) => ({ Id: String(i), ReceiptHandle: m.ReceiptHandle! })),
        }),
      );
    }
  };
  return {
    async consume(handle: (messages: Message[]) => Promise<Message[]>, until: () => boolean) {
      const running = Array.from({ length: WORKERS }, () => loop(handle));
      await waitFor(until);
      stopped = true;
      await Promise.all(running);
    },
  };
}

async function topicOf(sent: Job[]) {
  const local = await localKafka();
  await local.producer.send({
    topic: local.topic,
    messages: sent.map((job) => ({ key: job.key, value: JSON.stringify(job) })),
  });
  return local;
}
async function consumers(topic: string, count: number, handle: (value: string) => Promise<void>) {
  const kafka = new KafkaJS.Kafka({
    kafkaJS: { brokers: [BROKER], logLevel: KafkaJS.logLevel.NOTHING },
  });
  const all = await Promise.all(
    Array.from({ length: count }, async () => {
      const consumer = kafka.consumer({ 'group.id': topic, 'auto.offset.reset': 'earliest' });
      await consumer.connect();
      await consumer.subscribe({ topics: [topic] });
      await consumer.run({ eachMessage: ({ message }) => handle(message.value!.toString()) });
      return consumer;
    }),
  );
  return () => Promise.all(all.map((consumer) => consumer.disconnect()));
}

async function ordering() {
  const local = await topicOf(jobs);
  const kafka = worker();
  const stop = await consumers(local.topic, WORKERS, (value) => kafka.handle(JSON.parse(value)));
  await waitFor(() => kafka.result.handled >= EVENTS);
  await stop();
  await local.destroy();
  report('ordering, Kafka', kafka.result);

  const standard = worker();
  await (await queueOf(jobs, false)).consume(
    async (messages) => {
      // At once, like the deliver function does.
      await Promise.all(messages.map((m) => standard.handle(JSON.parse(m.Body!))));
      return messages;
    },
    () => standard.result.handled >= EVENTS,
  );
  report('ordering, SQS standard', standard.result);

  const fifo = worker();
  await (await queueOf(jobs, true)).consume(
    async (messages) => {
      for (const m of messages) await fifo.handle(JSON.parse(m.Body!));
      return messages;
    },
    () => fifo.result.handled >= EVENTS,
  );
  report('ordering, SQS FIFO', fifo.result);
}

/** One event that always fails, and nobody to set it aside. What else gets done in 5 seconds? */
async function poison() {
  const isPoison = (value: string) => value === JSON.stringify(jobs[0]);
  const local = await topicOf(jobs);
  let done = 0;
  const stop = await consumers(local.topic, WORKERS, async (value) => {
    if (isPoison(value)) throw new Error('poison');
    done++;
  });
  await sleep(5000);
  const ends = await local.admin.fetchTopicOffsets(local.topic);
  report('poison, Kafka', {
    done,
    waiting: EVENTS - 1 - done,
    partitionSizes: ends.map(({ high }) => Number(high)),
  });
  await stop();
  await local.destroy();

  let handled = 0;
  const from = Date.now();
  await (await queueOf(jobs, false)).consume(
    async (messages) => {
      const good = messages.filter((m) => !isPoison(m.Body!));
      handled += good.length;
      return good;
    },
    () => Date.now() - from > 5000 + EVENTS,
  );
  report('poison, SQS', { done: handled, waiting: EVENTS - 1 - handled });
}

/** How long each partition stands still when a consumer dies, or says goodbye. */
async function rebalancing(signal: 'SIGKILL' | 'SIGTERM', sessionTimeoutMs: number) {
  const local = await localKafka();
  const { pool, url } = await local.database('orders');
  await createTables(pool);
  const children = Array.from({ length: 3 }, () =>
    spawn(process.execPath, ['--import', 'tsx', 'examples/kafka/src/main.ts'], {
      env: {
        ...process.env,
        KAFKA_BROKER: BROKER,
        KAFKA_TOPIC: local.topic,
        KAFKA_GROUP: local.topic,
        DATABASE_URL: url,
        SESSION_TIMEOUT_MS: String(sessionTimeoutMs),
      },
      stdio: 'ignore',
    }),
  );
  let running = true;
  const producing = (async () => {
    for (let i = 0; running; i++) {
      const data = { orderId: `order-${i % 200}`, amount: 1, currency: 'usd' };
      const value = JSON.stringify({ id: newId('evt'), type: 'order.paid', data });
      await local.producer.send({
        topic: local.topic,
        messages: [{ key: data.orderId, value }],
      });
      await sleep(5);
    }
  })();

  const stalls = new Map<number, { offset: string; since: number; longest: number }>();
  let measuring = false;
  const watching = (async () => {
    while (running) {
      const { rows } = await pool.query('select partition, next_offset from progress');
      for (const { partition, next_offset } of rows) {
        const now = performance.now();
        const known = stalls.get(partition) ?? { offset: '', since: now, longest: 0 };
        if (measuring) known.longest = Math.max(known.longest, now - known.since);
        if (known.offset !== next_offset) Object.assign(known, { offset: next_offset, since: now });
        stalls.set(partition, known);
      }
      await sleep(20);
    }
  })();

  const { groups } = await (async () => {
    const steady = async () => {
      const group = await local.admin.describeGroups([local.topic]);
      const members = group.groups[0]?.members ?? [];
      return members.length === 3 && stalls.size === 6 ? group : undefined;
    };
    let found = await steady();
    while (!found) {
      await sleep(200);
      found = await steady();
    }
    return found;
  })();
  await sleep(3000);
  measuring = true;
  children[0]!.kill(signal);
  await sleep(sessionTimeoutMs * (signal === 'SIGKILL' ? 1 : 0) + 8000);
  running = false;
  await Promise.all([producing, watching]);
  for (const child of children) child.kill('SIGKILL');
  report(`rebalance after ${signal}, session timeout ${sessionTimeoutMs} ms`, {
    consumers: groups[0]?.members.length,
    longestStallMs: [...stalls.values()].map((s) => Math.round(s.longest)).sort((a, b) => a - b),
  });
  await local.destroy();
}

async function replay() {
  const local = await localKafka();
  const TOTAL = 20_000;
  for (let i = 0; i < TOTAL; i += 1000) {
    await local.producer.send({
      topic: local.topic,
      messages: Array.from({ length: 1000 }, (_, n) => {
        const data = { orderId: `order-${(i + n) % 500}`, amount: 1, currency: 'usd' };
        const value = JSON.stringify({ id: newId('evt'), type: 'order.paid', data });
        return { key: data.orderId, value };
      }),
    });
  }
  const { pool } = await local.database('replay');
  const from = performance.now();
  const { topic } = local;
  const consumer = await startConsumer({
    broker: BROKER,
    topic,
    group: topic,
    pool,
    read: readOrder,
  });
  await waitFor(async () =>
    Object.values(await lag(local.admin, pool, topic)).every((records) => records === 0),
  );
  const seconds = (performance.now() - from) / 1000;
  report('replay with one consumer', {
    events: TOTAL,
    seconds: Number(seconds.toFixed(1)),
    perSecond: Math.round(TOTAL / seconds),
  });
  await consumer.stop();
  await local.destroy();
}

/** From publishing to the webhook receiver, and to a Kafka consumer, for the same events. */
async function latency() {
  const system = await startHarness();
  await system.endpoint('/bench');
  const local = await localKafka();
  const reader = pollStream(
    system.resources.streamArn,
    createKafkaSink(local.producer, local.topic, () => undefined),
  );
  const consumedAt = new Map<string, number>();
  const stop = await consumers(local.topic, 1, async (value) => {
    consumedAt.set(JSON.parse(value).id, Date.now());
  });
  await sleep(5000);
  const publishedAt = new Map<string, number>();
  for (let n = 0; n < 100; n++) {
    const at = Date.now();
    void system
      .call('POST', '/v1/events', { type: 'bench.event', data: { n } })
      .then(({ body }) => publishedAt.set(body.id, at));
    await sleep(200);
  }
  await waitFor(() => consumedAt.size === 100 && system.receiver.received.length >= 100);
  const summary = (at: (id: string) => number) => {
    const sorted = [...publishedAt].map(([id, from]) => at(id) - from).sort((a, b) => a - b);
    return { p50: sorted[49], p95: sorted[94] };
  };
  report('latency at 5 events per second, ms', {
    webhook: summary((id) => system.receiver.received.find((r) => r.id === id)!.at),
    kafka: summary((id) => consumedAt.get(id)!),
  });
  await reader.stop();
  await stop();
  await local.destroy();
  await system.stop();
}

await ordering();
await poison();
await replay();
await latency();
await rebalancing('SIGTERM', 6000);
await rebalancing('SIGKILL', 6000);
await rebalancing('SIGKILL', 45_000);
process.exit(0);

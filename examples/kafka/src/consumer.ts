import { KafkaJS } from '@confluentinc/kafka-javascript';
import type { Pool } from 'pg';
import { applyBatch, createTables } from './apply.ts';
import type { Reader } from './orders.ts';

export interface ConsumerOptions {
  broker: string;
  topic: string;
  group: string;
  pool: Pool;
  read: Reader;
  /** How long the group waits for a silent consumer before giving its partitions to others. */
  sessionTimeoutMs?: number;
}

/** Kafka only decides who reads what. Where to continue comes from the database. */
export async function startConsumer(options: ConsumerOptions): Promise<{ stop(): Promise<void> }> {
  const { topic, pool } = options;
  await createTables(pool);
  const kafka = new KafkaJS.Kafka({
    kafkaJS: { brokers: [options.broker], logLevel: KafkaJS.logLevel.ERROR },
  });
  const consumer = kafka.consumer({
    'group.id': options.group,
    'session.timeout.ms': options.sessionTimeoutMs ?? 45_000,
    'heartbeat.interval.ms': 1000,
    'auto.offset.reset': 'earliest',
    'enable.auto.commit': false,
    // Consumers that keep their partitions go on reading while the others move.
    'partition.assignment.strategy': 'cooperative-sticky',
    rebalance_cb: async (event: { code: number }, assignment: KafkaJS.TopicPartition[]) => {
      if (event.code !== KafkaJS.ErrorCodes.ERR__ASSIGN_PARTITIONS) return undefined;
      const { rows } = await pool.query('select * from progress where topic = $1', [topic]);
      const saved = new Map(rows.map((row) => [row.partition, Number(row.next_offset)]));
      // A number: the client takes a string without complaint and then reads nothing.
      return assignment.map((a) => ({ ...a, offset: saved.get(a.partition) ?? 0 }));
    },
  });
  await consumer.connect();
  await consumer.subscribe({ topics: [topic] });
  await consumer.run({
    eachBatch: async ({ batch }) => {
      const records = batch.messages.map(({ offset, value }) => ({
        offset,
        value: value ?? Buffer.alloc(0),
      }));
      const { partition } = batch;
      await applyBatch(pool, { topic, partition, records }, options.read);
      // Only so that Kafka's own tools can show the lag. Nothing reads it back.
      const offset = String(BigInt(records.at(-1)!.offset) + 1n);
      await consumer.commitOffsets([{ topic, partition, offset }]).catch(() => {});
    },
  });
  return { stop: () => consumer.disconnect() };
}

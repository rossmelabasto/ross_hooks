import { randomUUID } from 'node:crypto';
import { KafkaJS } from '@confluentinc/kafka-javascript';
import { Pool } from 'pg';

export const BROKER = process.env.KAFKA_BROKER ?? '127.0.0.1:19092';
const DATABASE = process.env.DATABASE_URL ?? 'postgres://postgres:local@127.0.0.1:15434/postgres';

/** A new topic, an empty database schema and a producer, for one test or one demo. */
export async function localKafka(partitions = 6) {
  const name = `t${randomUUID().slice(0, 8)}`;
  const kafka = new KafkaJS.Kafka({
    kafkaJS: { brokers: [BROKER], logLevel: KafkaJS.logLevel.ERROR },
  });
  const admin = kafka.admin();
  // Idempotent: a retry inside the client neither repeats a record nor changes the order.
  const producer = kafka.producer({ kafkaJS: { idempotent: true } });
  await Promise.all([admin.connect(), producer.connect()]);
  await admin.createTopics({
    topics: [{ topic: name, numPartitions: partitions, replicationFactor: 1 }],
  });

  const schemas: string[] = [];
  const pools: Pool[] = [];
  const root = new Pool({ connectionString: DATABASE });
  return {
    topic: name,
    admin,
    producer,
    /** Each group keeps its results in its own schema. */
    async database(group: string) {
      const schema = `${name}_${group}`;
      schemas.push(schema);
      await root.query(`create schema ${schema}`);
      const url = `${DATABASE}?options=-c%20search_path%3D${schema}`;
      const pool = new Pool({ connectionString: url });
      pools.push(pool);
      return { pool, url };
    },
    async destroy() {
      await producer.disconnect();
      await admin.deleteTopics({ topics: [name] });
      await admin.disconnect();
      await Promise.all(pools.map((pool) => pool.end()));
      for (const schema of schemas) await root.query(`drop schema ${schema} cascade`);
      await root.end();
    },
  };
}

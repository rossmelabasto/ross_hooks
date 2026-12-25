import { Pool } from 'pg';
import { startConsumer } from './consumer.ts';
import { readOrder } from './orders.ts';

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`missing environment variable ${name}`);
  return value;
};

const pool = new Pool({ connectionString: required('DATABASE_URL') });
const consumer = await startConsumer({
  broker: required('KAFKA_BROKER'),
  topic: required('KAFKA_TOPIC'),
  group: required('KAFKA_GROUP'),
  sessionTimeoutMs: Number(process.env.SESSION_TIMEOUT_MS ?? 45_000),
  pool,
  read: readOrder,
});
const stop = async () => {
  await consumer.stop();
  await pool.end();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

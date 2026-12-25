import type { KafkaJS } from '@confluentinc/kafka-javascript';
import type { Pool } from 'pg';

/** Records written and not applied yet, per partition. */
export async function lag(
  admin: KafkaJS.Admin,
  pool: Pool,
  topic: string,
): Promise<Record<number, number>> {
  const ends = await admin.fetchTopicOffsets(topic);
  const { rows } = await pool.query('select * from progress where topic = $1', [topic]);
  const saved = new Map(rows.map((row) => [row.partition, Number(row.next_offset)]));
  return Object.fromEntries(
    ends.map(({ partition, high }) => [partition, Number(high) - (saved.get(partition) ?? 0)]),
  );
}

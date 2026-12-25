import { readFileSync } from 'node:fs';
import type { Pool, PoolClient } from 'pg';
import type { OrderEvent, Reader } from './orders.ts';

export interface PartitionBatch {
  topic: string;
  partition: number;
  records: { offset: string; value: Buffer }[];
}

export async function createTables(pool: Pool): Promise<void> {
  // Several consumers can start at once, and "if not exists" is not safe against that.
  await inTransaction(pool, async (client) => {
    await client.query('select pg_advisory_xact_lock(1)');
    await client.query(readFileSync(new URL('schema.sql', import.meta.url), 'utf8'));
  });
}

/**
 * Saves the results and the new offset together, so each record counts once however many times it
 * is delivered. The row of the partition is locked meanwhile: a consumer that lost the partition
 * but does not know it yet finds a later offset here, and its records are skipped.
 */
export async function applyBatch(pool: Pool, batch: PartitionBatch, read: Reader): Promise<void> {
  const { topic, partition, records } = batch;
  await inTransaction(pool, async (client) => {
    await client.query(
      'insert into progress (topic, partition) values ($1, $2) on conflict do nothing',
      [topic, partition],
    );
    const { rows } = await client.query(
      'select next_offset from progress where topic = $1 and partition = $2 for update',
      [topic, partition],
    );
    const next = BigInt(rows[0].next_offset);
    const pending = records.filter(({ offset }) => BigInt(offset) >= next);
    if (pending.length === 0) return;
    for (const { offset, value } of pending) {
      const result = tryRead(read, value);
      if ('event' in result) await applyEvent(client, result.event);
      else {
        // Trying again would fail the same way and hold back everything behind it.
        await client.query('insert into dead_letters values ($1, $2, $3, $4, $5)', [
          topic,
          partition,
          offset,
          value,
          result.reason,
        ]);
      }
    }
    await client.query('update progress set next_offset = $3 where topic = $1 and partition = $2', [
      topic,
      partition,
      String(BigInt(pending.at(-1)!.offset) + 1n),
    ]);
  });
}

/** Tries the dead letters again, for instance with a consumer that understands them. */
export async function redrive(
  pool: Pool,
  read: Reader,
): Promise<{ applied: number; left: number }> {
  return inTransaction(pool, async (client) => {
    const { rows } = await client.query('select * from dead_letters for update');
    let applied = 0;
    for (const { topic, partition, record_offset, value } of rows) {
      const result = tryRead(read, value);
      if (!('event' in result)) continue;
      await applyEvent(client, result.event);
      await client.query(
        'delete from dead_letters where topic = $1 and partition = $2 and record_offset = $3',
        [topic, partition, record_offset],
      );
      applied++;
    }
    return { applied, left: rows.length - applied };
  });
}

type ReadResult = { event: OrderEvent | undefined } | { reason: string };

function tryRead(read: Reader, value: Buffer): ReadResult {
  try {
    return { event: read(value.toString()) };
  } catch (error) {
    // The message can quote the record, and PostgreSQL does not accept this character in a text.
    return { reason: String(error).replaceAll('\0', '') };
  }
}

async function applyEvent(client: PoolClient, event: OrderEvent | undefined): Promise<void> {
  if (!event) return;
  // The offset stops a record from counting twice. This stops an event that is in the topic twice.
  const first = await client.query(
    'insert into applied_events values ($1) on conflict do nothing',
    [event.id],
  );
  if (first.rowCount === 0) return;
  const values = [event.orderId, event.status, event.amount, event.currency, event.id];
  const added = await client.query(
    `insert into orders (order_id, status, amount, currency, last_event_id)
     values ($1, $2, $3, $4, $5)
     on conflict (order_id) do nothing`,
    values,
  );
  if (added.rowCount === 1) return;
  // Event ids sort by creation time, so an older event that arrives late counts but does not win.
  await client.query(`update orders set events = events + 1 where order_id = $1`, [event.orderId]);
  await client.query(
    `update orders set status = $2, amount = $3, currency = $4, last_event_id = $5
     where order_id = $1 and last_event_id < $5`,
    values,
  );
}

async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let failed = true;
  try {
    await client.query('begin');
    const result = await work(client);
    await client.query('commit');
    failed = false;
    return result;
  } finally {
    client.release(failed); // closing the connection rolls back
  }
}

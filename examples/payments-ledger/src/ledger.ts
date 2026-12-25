import { readFileSync } from 'node:fs';
import type { Pool, PoolClient } from 'pg';

/** One change in the money the provider holds for us. */
export interface Movement {
  /** The provider's id for it. Booking the same id again does nothing. */
  id: string;
  /** Where the money came from or went to. */
  account: 'bank' | 'sales' | 'refunds' | 'disputes' | 'fees';
  paymentId?: string;
  /** Smallest unit of the currency. Positive when the provider holds more after it. */
  amount: number;
  currency: string;
}

export interface WebhookEvent {
  provider: string;
  id: string;
  type: string;
  movements: Movement[];
}

export async function createSchema(pool: Pool): Promise<void> {
  const { rows } = await pool.query(`select to_regclass('transactions') as found`);
  if (!rows[0].found)
    await pool.query(readFileSync(new URL('schema.sql', import.meta.url), 'utf8'));
}

/**
 * Everything happens in one database transaction. A crash at any point leaves either nothing, and
 * the provider sends the webhook again, or everything, and the repeat is recognised.
 */
export async function recordEvent(
  pool: Pool,
  event: WebhookEvent,
): Promise<'recorded' | 'repeated'> {
  return inTransaction(pool, async (client) => {
    // When two copies arrive at once, the second waits here until the first one commits.
    const { rowCount } = await client.query(
      `insert into webhook_events (provider, event_id, type) values ($1, $2, $3)
       on conflict do nothing`,
      [event.provider, event.id, event.type],
    );
    if (rowCount === 0) return 'repeated';
    // Always in the same order, so two events that share movements cannot deadlock.
    for (const movement of event.movements.toSorted((a, b) => (a.id < b.id ? -1 : 1))) {
      await book(client, event.provider, movement, event.id);
    }
    return 'recorded';
  });
}

export async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  let failed = true;
  try {
    await client.query('begin');
    const result = await work(client);
    await client.query('commit');
    failed = false;
    return result;
  } finally {
    // Closing the connection rolls back, and works even when the connection is what broke.
    client.release(failed);
  }
}

/** Different events can describe the same movement, so the event id is not enough to stop repeats. */
export async function book(
  client: PoolClient,
  provider: string,
  { id, account, paymentId, amount, currency }: Movement,
  eventId?: string,
): Promise<void> {
  if (!Number.isSafeInteger(amount)) throw new Error(`${id}: ${amount} is not an exact amount`);
  const created = await client.query(
    `insert into transactions (provider, movement_id, payment_id, currency, event_id)
     values ($1, $2, $3, $4, $5)
     on conflict (provider, movement_id) do nothing returning transaction_id`,
    [provider, id, paymentId, currency, eventId],
  );
  if (created.rowCount === 1) {
    await client.query(
      `insert into entries (transaction_id, account, amount)
       values ($1, 'provider_balance', $2::bigint), ($1, $3, -$2::bigint)`,
      [created.rows[0].transaction_id, amount, account],
    );
    return;
  }
  const same = await client.query(
    `select from transactions join entries using (transaction_id)
     where provider = $1 and movement_id = $2 and currency = $3 and account = $4 and amount = -$5::bigint`,
    [provider, id, currency, account, amount],
  );
  if (same.rowCount === 0) throw new Error(`${id} is already booked with other content`);
}

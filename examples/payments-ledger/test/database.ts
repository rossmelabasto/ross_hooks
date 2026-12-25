import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { createSchema } from '../src/ledger.ts';

/** An empty ledger of its own for every test: nothing can be deleted from a used one. */
export async function freshLedger() {
  const schema = `test_${randomUUID().replaceAll('-', '')}`;
  const pool = new Pool({
    connectionString:
      process.env.DATABASE_URL ?? 'postgres://postgres:local@127.0.0.1:15432/postgres',
    options: `-c search_path=${schema}`,
  });
  // Connections broken on purpose also complain while idle.
  pool.on('error', () => {});
  await pool.query(`create schema ${schema}`);
  await createSchema(pool);
  return {
    pool,
    async balances() {
      const { rows } = await pool.query('select account, amount from balances');
      return Object.fromEntries(rows.map((row) => [row.account, Number(row.amount)]));
    },
    async payments() {
      const { rows } = await pool.query('select * from payments order by payment_id');
      return rows.map((row) => ({
        id: row.payment_id as string,
        charged: Number(row.charged),
        refunded: Number(row.refunded),
        disputed: Number(row.disputed),
        status: row.status as string,
      }));
    },
    async drop() {
      await pool.query(`drop schema ${schema} cascade`);
      await pool.end();
    },
  };
}

/** A pool whose connections die, on request, before a statement or right after a commit. */
export function crashingPool(pool: Pool, crash: (point: 'statement' | 'committed') => boolean) {
  const connect = async () => {
    const client = await pool.connect();
    const die = (point: string) => {
      // The socket closes without a rollback, as when the process is killed.
      (
        client as unknown as { connection: { stream: { destroy(): void } } }
      ).connection.stream.destroy();
      throw new Error(`crashed: ${point}`);
    };
    return {
      release: (failed: boolean) => client.release(failed),
      query: async (sql: string, values?: unknown[]) => {
        if (crash('statement')) die(sql);
        const result = await client.query(sql, values);
        if (sql === 'commit' && crash('committed')) die('after commit');
        return result;
      },
    };
  };
  return { connect } as unknown as Pool;
}

import type { Pool } from 'pg';
import type Stripe from 'stripe';
import { book, inTransaction } from './ledger.ts';

export interface Difference {
  id: string;
  type: string;
  problem: 'not_in_ledger' | 'not_in_stripe' | 'different' | 'fee_not_booked';
  stripe?: string;
  ledger?: string;
}

export interface Reconciliation {
  checked: number;
  differences: Difference[];
}

/**
 * Compares the ledger with the balance transactions of Stripe, one by one. Comparing only totals
 * would miss two mistakes that cancel each other.
 *
 * Webhooks do not say what Stripe charged for a payment. The list does, so `bookFees` takes it
 * from there.
 */
export async function reconcile(
  pool: Pool,
  list: AsyncIterable<
    Pick<Stripe.BalanceTransaction, 'id' | 'type' | 'amount' | 'currency' | 'fee'>
  >,
  options: { bookFees?: boolean } = {},
): Promise<Reconciliation> {
  // The ledger is read first: what arrives meanwhile is then at worst "not in the ledger" yet.
  const { rows } = await pool.query<{ id: string; amount: string }>(
    `select movement_id as id, amount || ' ' || currency as amount
     from transactions join entries using (transaction_id)
     where provider = 'stripe' and account = 'provider_balance'`,
  );
  const booked = new Map(rows.map((row) => [row.id, row.amount]));
  const result: Reconciliation = { checked: 0, differences: [] };
  for await (const { id, type, amount, currency, fee } of list) {
    result.checked++;
    const expected = [
      { id, amount, isFee: false },
      { id: `${id}:fee`, amount: -fee, isFee: true },
    ].filter((movement) => movement.amount !== 0);
    for (const { id, amount, isFee } of expected) {
      const stripe = `${amount} ${currency}`;
      const ledger = booked.get(id);
      booked.delete(id);
      if (ledger === stripe) continue;
      if (ledger !== undefined) {
        result.differences.push({ id, type, problem: 'different', stripe, ledger });
      } else if (isFee && options.bookFees) {
        await inTransaction(pool, (tx) =>
          book(tx, 'stripe', { id, account: 'fees', amount, currency }),
        );
      } else {
        const problem = isFee ? 'fee_not_booked' : 'not_in_ledger';
        result.differences.push({ id, type, problem, stripe });
      }
    }
  }
  for (const [id, ledger] of booked) {
    result.differences.push({ id, type: 'unknown', problem: 'not_in_stripe', ledger });
  }
  return result;
}

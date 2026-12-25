import { generateSecret } from '@ross-hooks/signature';
import * as fc from 'fast-check';
import Stripe from 'stripe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startHarness, until } from '../../../tools/test/harness.ts';
import { FakeStripe, signLikeStripe } from '../src/fake-stripe.ts';
import { type Movement, recordEvent } from '../src/ledger.ts';
import { createReceiver } from '../src/receiver.ts';
import { reconcile } from '../src/reconcile.ts';
import { serve } from '../src/server.ts';
import { crashingPool, freshLedger } from './database.ts';

const SECRET = 'whsec_test';
let ledger: Awaited<ReturnType<typeof freshLedger>>;
beforeEach(async () => {
  ledger = await freshLedger();
});
afterEach(() => ledger.drop());

const senderTo = (pool = ledger.pool) => {
  const receive = createReceiver(pool, { stripe: SECRET, rossHooks: generateSecret() });
  return async ({ body }: { body: string }) => {
    const headers = { 'stripe-signature': signLikeStripe(SECRET, body) };
    const request = new Request('http://l/webhooks/stripe', { method: 'POST', headers, body });
    return (await receive(request)).status;
  };
};

const charge: Movement = {
  id: 'txn_1',
  account: 'sales',
  paymentId: 'ch_1',
  amount: 1000,
  currency: 'usd',
};
const record = (id: string, ...movements: Movement[]) =>
  recordEvent(ledger.pool, { provider: 'stripe', id, type: 'test', movements });

describe('what the database refuses, whoever asks', () => {
  beforeEach(() => record('evt_1', charge));
  const insert = `insert into transactions (provider, movement_id, currency) values`;

  it.each([
    [
      'an unbalanced transaction',
      `with t as (${insert} ('x', 'm', 'usd') returning transaction_id)
      select set_config('test.id', transaction_id::text, true) from t;
      insert into entries select current_setting('test.id')::bigint, * from (values ('sales', -5), ('bank', 4)) v`,
      /does not balance: -1/,
    ],
    ['a transaction without entries', `${insert} ('x', 'm', 'usd')`, /no entries/],
    [
      'entries added later, even if they balance',
      `insert into entries select transaction_id, a, n from transactions, (values ('bank', 5), ('fees', -5)) v(a, n)`,
      /is closed/,
    ],
    ['a changed amount', 'update entries set amount = amount * 2', /append-only/],
    ['a deleted entry', 'delete from entries', /append-only/],
    ['an emptied table', 'truncate transactions, entries', /append-only/],
    ['a currency that is not a code', `${insert} ('x', 'm', 'dollars')`, /currency_check/],
    ['a second booking of a movement', `${insert} ('stripe', 'txn_1', 'usd')`, /duplicate key/],
  ])('%s', async (_, sql, reason) => {
    await expect(ledger.pool.query(sql)).rejects.toThrow(reason);
    expect(await ledger.balances()).toEqual({ provider_balance: 1000, sales: -1000 });
  });
});

describe('recording', () => {
  it('books the same movement once, whichever events mention it', async () => {
    expect(await record('evt_1', charge)).toBe('recorded');
    expect(await record('evt_1', charge)).toBe('repeated');
    expect(await record('evt_2', charge)).toBe('recorded');
    expect(await ledger.balances()).toEqual({ provider_balance: 1000, sales: -1000 });
  });

  it('refuses a known movement with another amount, and forgets that event', async () => {
    await record('evt_1', charge);
    await expect(record('evt_2', { ...charge, amount: 2000 })).rejects.toThrow('other content');
    const { rows } = await ledger.pool.query('select event_id from webhook_events');
    expect(rows).toEqual([{ event_id: 'evt_1' }]);
  });

  it('keeps one of twenty copies that arrive at once', async () => {
    const answers = await Promise.all(Array.from({ length: 20 }, () => record('evt_1', charge)));
    expect(answers.filter((answer) => answer === 'recorded')).toHaveLength(1);
    expect(await ledger.balances()).toEqual({ provider_balance: 1000, sales: -1000 });
  });

  it('does not deadlock when two events list the same movements in opposite order', async () => {
    const other = { ...charge, id: 'txn_2' };
    for (let i = 0; i < 20; i++) {
      const pair = [charge, other].map((m) => ({ ...m, id: `${m.id}_${i}` }));
      await Promise.all([record(`a${i}`, ...pair), record(`b${i}`, ...pair.toReversed())]);
    }
    expect(await ledger.balances()).toEqual({ provider_balance: 40_000, sales: -40_000 });
  });

  it('keeps amounts exact up to the last integer JavaScript can count', async () => {
    await record('evt_1', { ...charge, amount: Number.MAX_SAFE_INTEGER });
    const { rows } = await ledger.pool.query(`select amount from entries where amount > 0`);
    expect(rows).toEqual([{ amount: '9007199254740991' }]);
    await expect(record('evt_2', { ...charge, id: 'txn_2', amount: 2 ** 53 })).rejects.toThrow(
      'not an exact amount',
    );
  });
});

describe('payments', () => {
  it('waits for the charge when the refund arrives first', async () => {
    const stripe = new FakeStripe();
    stripe.refund(stripe.charge(5000), 2000);
    const send = senderTo();
    const status = async () => (await ledger.payments())[0]?.status;
    const [, updated, refund] = stripe.events;
    await send(refund!);
    expect(await status()).toBe('waiting_for_charge');
    await send(updated!);
    expect(await status()).toBe('partially_refunded');
  });

  it('shows a payment that was both refunded and taken back by the bank', async () => {
    const stripe = new FakeStripe();
    const paid = stripe.charge(5000);
    stripe.refund(paid, 5000);
    stripe.dispute(paid, 5000);
    for (const event of stripe.events) await senderTo()(event);
    expect(await ledger.payments()).toMatchObject([{ status: 'over_refunded' }]);
  });
});

type Step = { kind: 'refund' | 'failed_refund' | 'dispute' | 'won_dispute'; percent: number };
const histories = fc.array(
  fc.record({
    amount: fc.integer({ min: 50, max: 99_999_999 }),
    steps: fc.array(
      fc.record<Step>({
        kind: fc.constantFrom('refund', 'failed_refund', 'dispute', 'won_dispute'),
        percent: fc.integer({ min: 1, max: 100 }),
      }),
      { maxLength: 4 },
    ),
  }),
  { minLength: 1, maxLength: 4 },
);

/** Same choices for the same seed. What the database does first still varies between runs. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 2 ** 32;
    return state / 2 ** 32;
  };
}

it('ends with the same books for any order, repetition and crash', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const seen = { deliveries: 0, statement: 0, committed: 0 };
  await fc.assert(
    fc.asyncProperty(histories, fc.nat(), async (history, seed) => {
      const random = seeded(seed);
      const stripe = new FakeStripe();
      const expected = history.map(({ amount, steps }) => {
        const paid = stripe.charge(amount);
        const payment = { id: paid.id, charged: amount, refunded: 0, disputed: 0 };
        for (const { kind, percent } of steps) {
          const part = Math.ceil((amount * percent) / 100);
          if (kind === 'refund' || kind === 'failed_refund') {
            const refund = stripe.refund(paid, part);
            if (kind === 'refund') payment.refunded += part;
            else stripe.failRefund(refund);
          } else {
            const dispute = stripe.dispute(paid, part);
            if (kind === 'dispute') payment.disputed += part;
            else stripe.winDispute(dispute);
          }
        }
        return payment;
      });

      const books = await freshLedger();
      try {
        const send = senderTo(
          crashingPool(books.pool, (point) => {
            const crashes = random() < 0.05;
            if (crashes) seen[point]++;
            return crashes;
          }),
        );
        // Like Stripe: several at once, some twice, and again until the answer is 200.
        let pending = [...stripe.events, ...stripe.events.filter(() => random() < 0.3)];
        while (pending.length > 0) {
          const shuffled = pending
            .map((event) => ({ event, at: random() }))
            .sort((a, b) => a.at - b.at)
            .map(({ event }) => event);
          const now = shuffled.splice(0, 6);
          const statuses = await Promise.all(now.map(send));
          seen.deliveries += now.length;
          pending = [...shuffled, ...now.filter((_, i) => statuses[i] !== 200)];
        }

        const payments = (await books.payments()).map(({ status: _, ...payment }) => payment);
        expect(payments).toEqual(expected);
        const list = async function* () {
          yield* stripe.balance;
        };
        expect((await reconcile(books.pool, list(), { bookFees: true })).differences).toEqual([]);
        const net = stripe.balance.reduce((sum, t) => sum + t.net, 0);
        expect((await books.balances()).provider_balance ?? 0).toBe(net);
      } finally {
        await books.drop();
      }
    }),
    { numRuns: Number(process.env.RUNS ?? 100) },
  );
  // The property proves nothing unless both kinds of crash really happened.
  expect(seen.statement).toBeGreaterThan(0);
  expect(seen.committed).toBeGreaterThan(0);
  console.info(JSON.stringify(seen));
}, 120_000);

describe('reconciliation', () => {
  it('finds what is missing, changed or unknown, through the official library', async () => {
    const stripe = new FakeStripe();
    // More than one page of the list.
    for (let i = 0; i < 130; i++) stripe.charge(1000 + i);
    const send = senderTo();
    const lost = stripe.balance[7]!;
    const changed = stripe.balance[70]!;
    await Promise.all(stripe.events.filter((e) => !e.body.includes(lost.id)).map(send));
    changed.amount += 1;
    await record('evt_other', { ...charge, id: 'txn_made_up' });

    const api = await stripe.listen();
    const client = new Stripe('sk_test_fake', {
      host: api.url.hostname,
      port: api.url.port,
      protocol: 'http',
      telemetry: false,
    });
    const run = (bookFees = false) =>
      reconcile(ledger.pool, client.balanceTransactions.list({ limit: 100 }), { bookFees });
    try {
      const first = await run();
      expect(first.checked).toBe(130);
      const fees = first.differences.filter((d) => d.problem === 'fee_not_booked');
      expect(fees).toHaveLength(130);
      const others = [
        {
          id: changed.id,
          type: 'charge',
          problem: 'different',
          stripe: '1071 usd',
          ledger: '1070 usd',
        },
        { id: lost.id, type: 'charge', problem: 'not_in_ledger', stripe: '1007 usd' },
        { id: 'txn_made_up', type: 'unknown', problem: 'not_in_stripe', ledger: '1000 usd' },
      ];
      expect(first.differences.filter((d) => d.problem !== 'fee_not_booked')).toEqual(others);
      expect((await run(true)).differences).toEqual(others);
      expect((await run()).differences).toEqual(others);
      expect((await ledger.balances()).fees).toBe(
        stripe.balance.reduce((sum, t) => sum + t.fee, 0),
      );
    } finally {
      await api.stop();
    }
  });
});

it('keeps exact books behind the real ross_hooks, which repeats and reorders', async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const system = await startHarness({
    retrySchedule: '0.1,0.2,0.3,0.4,0.5,0.6',
    // Repeats every batch, as SQS may do.
    wrapDeliver: (deliver) => async (batch) =>
      (await Promise.all([deliver(batch), deliver(batch)]))[0],
  });
  let receive = async (_: Request) => new Response('', { status: 503 });
  let failures = 0;
  const server = await serve((request) => receive(request), 0);
  try {
    const { port } = server.address() as { port: number };
    const { body } = await system.call('POST', '/v1/endpoints', {
      url: `http://127.0.0.1:${port}/webhooks/ross-hooks`,
      eventTypes: ['payment.*'],
    });
    const real = createReceiver(ledger.pool, { stripe: SECRET, rossHooks: body.secret });
    // One answer in three is lost after the payment was recorded, so it comes back.
    receive = async (request) => {
      const answer = await real(request);
      if (Math.random() > 1 / 3) return answer;
      failures++;
      return new Response('', { status: 502 });
    };
    const publish = (type: string, paymentId: string, amount: number) =>
      system.call('POST', '/v1/events', {
        type,
        data: { movementId: `${type}:${paymentId}`, paymentId, amount, currency: 'bob' },
      });
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => [
        publish('payment.charged', `p${i}`, 1000),
        publish('payment.refunded', `p${i}`, 300),
      ]).flat(),
    );
    await until('every payment is recorded', async () => {
      const { rows } = await ledger.pool.query('select count(*)::int as n from webhook_events');
      return rows[0].n === 40;
    });
    expect(await ledger.balances()).toEqual({
      provider_balance: 14_000,
      sales: -20_000,
      refunds: 6_000,
    });
    expect((await ledger.payments()).every((p) => p.status === 'partially_refunded')).toBe(true);
    expect(failures).toBeGreaterThan(0);
  } finally {
    server.closeAllConnections();
    server.close();
    await system.stop();
  }
});

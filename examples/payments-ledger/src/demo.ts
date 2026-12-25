import { Pool } from 'pg';
import Stripe from 'stripe';
import { FakeStripe, signLikeStripe } from './fake-stripe.ts';
import { createSchema } from './ledger.ts';
import { createReceiver } from './receiver.ts';
import { reconcile } from './reconcile.ts';

const SECRET = 'whsec_only_for_the_demo';
const schema = `demo_${Date.now()}`;
const pool = new Pool({
  connectionString: 'postgres://postgres:local@127.0.0.1:15432/postgres',
  options: `-c search_path=${schema}`,
});
await pool.query(`create schema ${schema}`);
await createSchema(pool);
const receive = createReceiver(pool, { stripe: SECRET, rossHooks: 'whsec_' });

const shop = new FakeStripe();
const paid = shop.charge(5000);
shop.refund(paid, 1200);
const returned = shop.charge(2000);
shop.failRefund(shop.refund(returned, 2000));
const disputed = shop.charge(9900);
shop.dispute(disputed, 9900);
shop.payout(3000);

const lost = shop.events.find((event) => event.type === 'refund.created')!;
// Backwards, so every refund comes before its charge, and everything twice at the same time.
const deliveries = shop.events
  .toReversed()
  .filter((event) => event !== lost)
  .flatMap((event) => [event, event]);
const answers = await Promise.all(
  deliveries.map(async ({ body }) => {
    const headers = { 'stripe-signature': signLikeStripe(SECRET, body) };
    const url = 'http://demo/webhooks/stripe';
    return (await receive(new Request(url, { method: 'POST', headers, body }))).text();
  }),
);
const times = (answer: string) => answers.filter((a) => a === answer).length;
console.info(
  `${deliveries.length} webhooks: ${times('recorded')} recorded, ${times('repeated')} repeated`,
);

const show = async (view: string) =>
  console.table((await pool.query(`select * from ${view} order by 1, 2, 3`)).rows);
await show('payments');

const api = await shop.listen();
const stripe = new Stripe('sk_test_demo', {
  host: api.url.hostname,
  port: api.url.port,
  protocol: 'http',
});
const { differences } = await reconcile(pool, stripe.balanceTransactions.list(), {
  bookFees: true,
});
console.info(`Reconciliation, after losing the webhook ${lost.id} (${lost.type}) on purpose:`);
console.table(differences);
await show('balances');
console.info(`Stripe says it holds ${shop.balance.reduce((sum, t) => sum + t.net, 0)}`);

await api.stop();
await pool.query(`drop schema ${schema} cascade`);
await pool.end();

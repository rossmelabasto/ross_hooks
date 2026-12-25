import { Pool } from 'pg';
import Stripe from 'stripe';
import { createSchema } from './ledger.ts';
import { createReceiver } from './receiver.ts';
import { reconcile } from './reconcile.ts';
import { serve } from './server.ts';

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`missing environment variable ${name}`);
  return value;
};

const [command, ...flags] = process.argv.slice(2);
const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ?? 'postgres://postgres:local@127.0.0.1:15432/postgres',
});

if (command === 'serve') {
  const receiver = createReceiver(pool, {
    stripe: required('STRIPE_WEBHOOK_SECRET'),
    rossHooks: required('ROSS_HOOKS_SECRET'),
  });
  await createSchema(pool);
  await serve(receiver, Number(process.env.PORT ?? 14400));
} else if (command === 'reconcile') {
  const stripe = new Stripe(required('STRIPE_API_KEY'));
  const list = stripe.balanceTransactions.list({ limit: 100 });
  const { checked, differences } = await reconcile(pool, list, {
    bookFees: flags.includes('--book-fees'),
  });
  console.table(differences);
  console.info(`${checked} balance transactions, ${differences.length} differences`);
  await pool.end();
  process.exitCode = differences.length > 0 ? 1 : 0;
} else {
  console.error('usage: cli.ts serve | reconcile [--book-fees]');
  process.exitCode = 2;
}

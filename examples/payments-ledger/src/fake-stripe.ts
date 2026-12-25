import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type Stripe from 'stripe';

type BalanceTransaction = Pick<
  Stripe.BalanceTransaction,
  'id' | 'object' | 'type' | 'amount' | 'currency' | 'fee' | 'net' | 'created'
>;

/** Builds the header as the Stripe docs describe it, without the library that will check it. */
export function signLikeStripe(secret: string, body: string, timestamp = Date.now() / 1000) {
  const t = Math.floor(timestamp);
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
}

/**
 * The part of Stripe this example needs, with no account: objects and events shaped like API
 * version 2026-12-16, and the list of balance transactions that is the truth about the money.
 */
export class FakeStripe {
  readonly events: { id: string; type: string; body: string }[] = [];
  readonly balance: BalanceTransaction[] = [];
  private readonly currency: string;
  private count = 0;

  constructor(currency = 'usd') {
    this.currency = currency;
  }

  /** `charge.succeeded` arrives before the money moves; `charge.updated` says when it did. */
  charge(amount: number) {
    const charge = {
      id: this.id('ch'),
      object: 'charge',
      amount,
      amount_captured: amount,
      amount_refunded: 0,
      balance_transaction: null as string | null,
      captured: true,
      currency: this.currency,
      status: 'succeeded',
    };
    this.emit('charge.succeeded', charge);
    charge.balance_transaction = this.move('charge', amount, Math.round(amount * 0.029) + 30);
    this.emit('charge.updated', charge, { balance_transaction: null });
    return charge;
  }

  refund(charge: { id: string; amount: number; amount_refunded: number }, amount: number) {
    const refund = {
      id: this.id('re'),
      object: 'refund',
      amount,
      balance_transaction: this.move('refund', -amount),
      failure_balance_transaction: undefined as string | undefined,
      charge: charge.id,
      currency: this.currency,
      status: 'succeeded',
    };
    charge.amount_refunded += amount;
    this.emit('refund.created', refund);
    this.emit('charge.refunded', charge);
    return refund;
  }

  failRefund(refund: ReturnType<FakeStripe['refund']>) {
    refund.status = 'failed';
    refund.failure_balance_transaction = this.move('refund_failure', refund.amount);
    // One change, two events: the ledger has to notice that it is the same money.
    this.emit('refund.updated', refund);
    this.emit('refund.failed', refund);
  }

  dispute(charge: { id: string }, amount: number) {
    const dispute = {
      id: this.id('du'),
      object: 'dispute',
      amount,
      balance_transactions: [] as BalanceTransaction[],
      charge: charge.id,
      currency: this.currency,
      status: 'needs_response',
    };
    this.move('adjustment', -amount, 1500);
    dispute.balance_transactions.push(this.balance.at(-1)!);
    this.emit('charge.dispute.created', dispute);
    this.emit('charge.dispute.funds_withdrawn', dispute);
    return dispute;
  }

  winDispute(dispute: ReturnType<FakeStripe['dispute']>) {
    dispute.status = 'won';
    this.move('adjustment', dispute.amount);
    dispute.balance_transactions.push(this.balance.at(-1)!);
    this.emit('charge.dispute.funds_reinstated', dispute);
    this.emit('charge.dispute.closed', dispute);
  }

  payout(amount: number) {
    const payout = {
      id: this.id('po'),
      object: 'payout',
      amount,
      balance_transaction: this.move('payout', -amount),
      failure_balance_transaction: null,
      currency: this.currency,
      status: 'paid',
    };
    this.emit('payout.created', payout);
    this.emit('payout.paid', payout);
  }

  /** Serves `GET /v1/balance_transactions` page by page, newest first, like the real one. */
  async listen(): Promise<{ url: URL; stop(): Promise<void> }> {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://fake');
      if (url.pathname !== '/v1/balance_transactions') return void res.writeHead(404).end('{}');
      const all = this.balance.toReversed();
      const after = url.searchParams.get('starting_after');
      const from = after ? all.findIndex((t) => t.id === after) + 1 : 0;
      const to = from + Number(url.searchParams.get('limit') ?? 10);
      const page = {
        object: 'list',
        url: '/v1/balance_transactions',
        has_more: to < all.length,
        data: all.slice(from, to),
      };
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(page));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return {
      url: new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
      stop: async () => {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      },
    };
  }

  private move(type: string, amount: number, fee = 0): string {
    const id = this.id('txn');
    this.balance.push({
      id,
      object: 'balance_transaction',
      type,
      amount,
      currency: this.currency,
      fee,
      net: amount - fee,
      created: Math.floor(Date.now() / 1000),
    });
    return id;
  }

  private emit(type: string, object: object, previous_attributes?: object) {
    const id = this.id('evt');
    const event = {
      id,
      object: 'event',
      api_version: '2026-12-16.endive',
      created: Math.floor(Date.now() / 1000),
      data: { object, previous_attributes },
      livemode: false,
      type,
    };
    // Turned into text now: an event keeps showing its object as it was at that moment.
    this.events.push({ id, type, body: JSON.stringify(event) });
  }

  private id = (prefix: string) => `${prefix}_${String(++this.count).padStart(6, '0')}`;
}

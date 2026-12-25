import type Stripe from 'stripe';
import { z } from 'zod';
import type { Movement, WebhookEvent } from './ledger.ts';

const idOf = (reference: string | { id: string }) =>
  typeof reference === 'string' ? reference : reference.id;

/**
 * Money moved when Stripe created a balance transaction for it, and only then: a charge can succeed
 * before its money moves, and a refund can wait. Its id also makes the order of events irrelevant,
 * because each event adds the movements it knows about and none depends on another.
 */
export function fromStripe(event: Stripe.Event): WebhookEvent {
  return { provider: 'stripe', id: event.id, type: event.type, movements: stripeMovements(event) };
}

function stripeMovements(event: Stripe.Event): Movement[] {
  switch (event.type) {
    case 'charge.succeeded':
    case 'charge.captured':
    case 'charge.updated':
    case 'charge.failed': {
      const charge = event.data.object;
      return moved(charge, 'sales', charge.amount_captured, charge.id);
    }
    // Not charge.refunded: it carries the total refunded so far, not what was refunded now.
    case 'refund.created':
    case 'refund.updated':
    case 'refund.failed': {
      const refund = event.data.object;
      return moved(refund, 'refunds', -refund.amount, refund.charge && idOf(refund.charge));
    }
    case 'payout.created':
    case 'payout.updated':
    case 'payout.paid':
    case 'payout.failed':
    case 'payout.canceled':
      return moved(event.data.object, 'bank', -event.data.object.amount);
    case 'charge.dispute.created':
    case 'charge.dispute.updated':
    case 'charge.dispute.funds_withdrawn':
    case 'charge.dispute.funds_reinstated':
    case 'charge.dispute.closed': {
      const dispute = event.data.object;
      return dispute.balance_transactions.map(({ id, amount, currency }) => ({
        id,
        account: 'disputes',
        paymentId: idOf(dispute.charge),
        amount,
        currency,
      }));
    }
    default:
      return [];
  }
}

/** The movement, and the one that undid it when it failed later. */
function moved(
  object: Pick<Stripe.Payout, 'balance_transaction' | 'currency'> &
    Partial<Pick<Stripe.Payout, 'failure_balance_transaction'>>,
  account: Movement['account'],
  amount: number,
  paymentId?: string | null,
): Movement[] {
  const base = { account, currency: object.currency, paymentId: paymentId ?? undefined };
  const { balance_transaction: made, failure_balance_transaction: undone } = object;
  return [
    ...(made ? [{ ...base, id: idOf(made), amount }] : []),
    ...(undone ? [{ ...base, id: idOf(undone), amount: -amount }] : []),
  ];
}

const KINDS = {
  'payment.charged': { account: 'sales', sign: 1 },
  'payment.refunded': { account: 'refunds', sign: -1 },
  'payment.refund_failed': { account: 'refunds', sign: 1 },
} as const;

const envelope = z.object({ type: z.string(), data: z.json() });
const paymentData = z.object({
  movementId: z.string().min(1),
  paymentId: z.string().min(1),
  amount: z.int().positive(),
  currency: z.string().regex(/^[a-z]{3}$/),
});

/** Events an app publishes through ross_hooks. Throws a ZodError when a payment is malformed. */
export function fromRossHooks(id: string, body: unknown): WebhookEvent {
  const { type, data } = envelope.parse(body);
  const event = { provider: 'ross_hooks', id, type };
  if (!Object.hasOwn(KINDS, type)) return { ...event, movements: [] };
  const { account, sign } = KINDS[type as keyof typeof KINDS];
  const { movementId, paymentId, amount, currency } = paymentData.parse(data);
  return {
    ...event,
    movements: [{ id: movementId, account, paymentId, amount: amount * sign, currency }],
  };
}

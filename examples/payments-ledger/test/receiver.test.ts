import { generateSecret, sign } from '@ross-hooks/signature';
import type { Pool } from 'pg';
import Stripe from 'stripe';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fromRossHooks, fromStripe } from '../src/events.ts';
import { FakeStripe, signLikeStripe } from '../src/fake-stripe.ts';
import { createReceiver } from '../src/receiver.ts';

const secrets = { stripe: 'whsec_test', rossHooks: generateSecret() };
const connect = vi.fn(async () => {
  throw new Error('no database');
});
const receive = createReceiver({ connect } as unknown as Pool, secrets);
const post = async (path: string, headers: Record<string, string>, body: string) =>
  (await receive(new Request(`http://local${path}`, { method: 'POST', headers, body }))).status;
beforeEach(() => void connect.mockClear());

describe('signatures', () => {
  const stripe = new FakeStripe();
  stripe.charge(500);
  const { body } = stripe.events[0]!;
  const now = Math.floor(Date.now() / 1000);

  it('builds the same header as the official library', () => {
    expect(signLikeStripe(secrets.stripe, body, now)).toBe(
      Stripe.webhooks.generateTestHeaderString({
        payload: body,
        secret: secrets.stripe,
        timestamp: now,
      }),
    );
  });

  it.each([
    ['another secret', signLikeStripe('whsec_other', body), body],
    ['a changed amount', signLikeStripe(secrets.stripe, body), body.replaceAll('500', '900')],
    ['an old request', signLikeStripe(secrets.stripe, body, now - 301), body],
    ['a scheme that is not v1', signLikeStripe(secrets.stripe, body).replace('v1=', 'v0='), body],
    ['no header', '', body],
  ])('rejects %s without touching the database', async (_, header, sent) => {
    expect(await post('/webhooks/stripe', { 'stripe-signature': header }, sent)).toBe(401);
    expect(connect).not.toHaveBeenCalled();
  });

  it('accepts any of the signatures sent while a secret is being replaced', async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});
    const [, valid] = signLikeStripe(secrets.stripe, body, now).split(',');
    const header = `t=${now},v1=${'0'.repeat(64)},${valid},destination=we_1`;
    // 500 because there is no database here: it got past the signature.
    expect(await post('/webhooks/stripe', { 'stripe-signature': header }, body)).toBe(500);
  });

  it('does not accept the signature of one sender on the route of the other', async () => {
    const headers = { ...sign([secrets.rossHooks], 'evt_1', now, body) };
    expect(await post('/webhooks/stripe', headers, body)).toBe(401);
    const stripeHeader = { 'stripe-signature': signLikeStripe(secrets.stripe, body) };
    expect(await post('/webhooks/ross-hooks', stripeHeader, body)).toBe(401);
  });

  it('answers 422 to a signed payment that makes no sense', async () => {
    const send = (data: object) => {
      const payment = JSON.stringify({ type: 'payment.charged', data });
      return post(
        '/webhooks/ross-hooks',
        { ...sign([secrets.rossHooks], 'evt_1', now, payment) },
        payment,
      );
    };
    const data = { movementId: 'm1', paymentId: 'p1', amount: 1000, currency: 'usd' };
    for (const wrong of [{ amount: 10.5 }, { amount: -1 }, { currency: 'USD' }, { movementId: '' }])
      expect(await send({ ...data, ...wrong }), JSON.stringify(wrong)).toBe(422);
    expect(connect).not.toHaveBeenCalled();
  });
});

describe('movements', () => {
  const movementsOf = (stripe: FakeStripe) =>
    stripe.events.map(({ type, body }) => [
      type,
      fromStripe(JSON.parse(body)).movements.map((m) => [m.account, m.amount]),
    ]);

  it('books a charge when its money moves, not when it succeeds', () => {
    const stripe = new FakeStripe();
    stripe.charge(5000);
    expect(movementsOf(stripe)).toEqual([
      ['charge.succeeded', []],
      ['charge.updated', [['sales', 5000]]],
    ]);
  });

  it('ignores the running total of charge.refunded', () => {
    const stripe = new FakeStripe();
    stripe.refund(stripe.charge(5000), 100);
    expect(movementsOf(stripe).slice(2)).toEqual([
      ['refund.created', [['refunds', -100]]],
      ['charge.refunded', []],
    ]);
  });

  it('gives a failed refund back, even when it is the only event that arrives', () => {
    const stripe = new FakeStripe();
    stripe.failRefund(stripe.refund(stripe.charge(5000), 100));
    expect(movementsOf(stripe).at(-1)).toEqual([
      'refund.failed',
      [
        ['refunds', -100],
        ['refunds', 100],
      ],
    ]);
  });

  it('records events it does not know without moving money', () => {
    expect(fromRossHooks('evt_1', { type: 'constructor', data: null }).movements).toEqual([]);
    expect(fromStripe({ id: 'evt_1', type: 'customer.created' } as Stripe.Event).movements).toEqual(
      [],
    );
  });
});

import { SignatureError, verify } from '@ross-hooks/signature';
import type { Pool } from 'pg';
import Stripe from 'stripe';
import { ZodError } from 'zod';
import { fromRossHooks, fromStripe } from './events.ts';
import { recordEvent, type WebhookEvent } from './ledger.ts';

export interface Secrets {
  stripe: string;
  rossHooks: string;
}

/** Answers 2xx only after the money is in the ledger. Anything else makes the sender try again. */
export function createReceiver(pool: Pool, secrets: Secrets) {
  // Both signatures cover the exact bytes, so they are checked before parsing.
  const readers: Record<string, (headers: Headers, body: string) => WebhookEvent> = {
    '/webhooks/stripe': (headers, body) =>
      fromStripe(
        Stripe.webhooks.constructEvent(body, headers.get('stripe-signature') ?? '', secrets.stripe),
      ),
    '/webhooks/ross-hooks': (headers, body) =>
      fromRossHooks(verify(secrets.rossHooks, headers, body).id, JSON.parse(body)),
  };

  return async (request: Request): Promise<Response> => {
    const read = readers[new URL(request.url).pathname];
    if (!read) return new Response('not found', { status: 404 });
    if (request.method !== 'POST') return new Response('POST only', { status: 405 });
    try {
      const event = read(request.headers, await request.text());
      return new Response(await recordEvent(pool, event));
    } catch (error) {
      if (
        error instanceof SignatureError ||
        error instanceof Stripe.errors.StripeSignatureVerificationError
      ) {
        return new Response('bad signature', { status: 401 });
      }
      if (error instanceof ZodError) return new Response(error.message, { status: 422 });
      console.error(JSON.stringify({ message: 'webhook not recorded', error: String(error) }));
      return new Response('try again later', { status: 500 });
    }
  };
}

import { z } from 'zod';

// Strict about what reaches the database: a value it refused would stop the whole partition.
const id = z.string().regex(/^[\w-]{1,64}$/);
const currency = z.string().regex(/^[a-z]{3}$/);

const envelope = z.object({ id, type: z.string(), data: z.unknown() });
const orderType = z.string().regex(/^order\.[a-z_]{1,32}$/);

// Fields it does not know are ignored, so a compatible change does not need a new consumer.
const v1 = z.object({ orderId: id, amount: z.int(), currency });

const v3 = z
  .object({ orderId: id, amount: z.object({ value: z.int(), currency }) })
  .transform(({ orderId, amount }) => ({
    orderId,
    amount: amount.value,
    currency: amount.currency,
  }));

export interface OrderEvent extends z.infer<typeof v1> {
  id: string;
  status: string;
}

/** Nothing for events about something else. Throws when an order event cannot be understood. */
export type Reader = (value: string) => OrderEvent | undefined;

const reader =
  (schema: z.ZodType<z.infer<typeof v1>>): Reader =>
  (value) => {
    const event = envelope.parse(JSON.parse(value));
    if (!event.type.startsWith('order.')) return undefined;
    const status = orderType.parse(event.type).slice('order.'.length);
    return { id: event.id, status, ...schema.parse(event.data) };
  };

export const readOrder = reader(v1);

/** Understands both shapes, because the topic keeps the old events too. */
export const readOrderV3 = reader(z.union([v1, v3]));

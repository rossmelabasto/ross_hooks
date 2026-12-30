import type { Delivery, Endpoint, HookEvent } from '@ross-hooks/core';

export type {
  Attempt,
  Delivery,
  DeliveryStatus,
  Diagnosis,
  Heartbeat,
  StatsBucket,
} from '@ross-hooks/core';

export type PublicEndpoint = Omit<Endpoint, 'secrets'>;
export type PublicEvent = Omit<HookEvent, 'payload'> & { data: unknown };

export interface EventRow {
  id: string;
  type: string;
  createdAt: string;
  isTest: boolean;
  /** Unset until the dispatcher has looked for matching endpoints. */
  endpointCount?: number;
  /** Unset when the event is older than the failed deliveries that were read. */
  failedCount?: number;
  preview: string;
}

export interface Page<T> {
  items: T[];
  cursor?: string;
}
export type DeadPage = Page<Delivery>;

export type EndpointStatus = 'active' | 'paused' | 'disabled';
export type DeliveryStatus = 'scheduled' | 'in_flight' | 'delivered' | 'dead';
export type AttemptOutcome = 'success' | 'retryable' | 'permanent';

export type ErrorKind =
  | 'http_status'
  | 'timeout'
  | 'dns'
  | 'connection'
  | 'tls'
  | 'blocked_address'
  | 'endpoint_inactive'
  | 'unknown';

export interface App {
  id: string;
  name: string;
  createdAt: string;
}

/** `read` keys can look at everything except signing secrets, and change nothing. */
export type KeyAccess = 'full' | 'read';

export interface EndpointSecret {
  value: string;
  createdAt: string;
  /** Set on the previous secret during a rotation: it keeps signing until then. */
  expiresAt?: string;
}

export interface Endpoint {
  id: string;
  appId: string;
  url: string;
  description: string;
  /** Exact types (`invoice.paid`), prefixes (`invoice.*`) or `*`. */
  eventTypes: string[];
  secrets: EndpointSecret[];
  status: EndpointStatus;
  disabledReason?: string;
  /** Deliveries that ended dead in a row; reset by any success. */
  consecutiveFailures: number;
  createdAt: string;
  updatedAt: string;
}

export interface HookEvent {
  id: string;
  appId: string;
  type: string;
  /** Exact JSON sent to receivers. Stored as text so every retry signs identical bytes. */
  payload: string;
  createdAt: string;
  idempotencyKey?: string;
  /** Only for test events: skip matching and send to this endpoint. */
  targetEndpointId?: string;
  endpointCount?: number;
}

export interface Delivery {
  appId: string;
  eventId: string;
  endpointId: string;
  eventType: string;
  status: DeliveryStatus;
  /** Bumped every time the delivery is (re)scheduled. Queue messages carry it, so old ones are recognised as stale. */
  seq: number;
  /** Attempts in the current cycle; a replay resets it. */
  attempts: number;
  totalAttempts: number;
  nextAttemptAt: string;
  leaseUntil?: number;
  leaseToken?: string;
  lastStatusCode?: number;
  lastErrorKind?: ErrorKind;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Attempt {
  appId: string;
  eventId: string;
  endpointId: string;
  n: number;
  startedAt: string;
  durationMs: number;
  outcome: AttemptOutcome;
  statusCode?: number;
  errorKind?: ErrorKind;
  errorMessage?: string;
  /** First bytes of the receiver's answer. Untrusted text. */
  responseSnippet?: string;
}

/** Written by the Python diagnose service. */
export interface Diagnosis {
  eventId: string;
  endpointId: string;
  category: string;
  confidence: number;
  summary: string;
  suggestedAction: string;
  source: 'rules' | 'llm';
  model?: string;
  createdAt: string;
}

export interface StatsBucket {
  /** UTC hour, `2026-12-24T15`. */
  hour: string;
  events: number;
  delivered: number;
  dead: number;
  attempts: number;
  failedAttempts: number;
  /** Attempt counts per LATENCY_BUCKETS_MS, plus a last one for anything slower. */
  latency: number[];
}

export const LATENCY_BUCKETS_MS = [25, 50, 100, 250, 500, 1000, 2500, 5000, 10000] as const;

/** A job that has to say it is alive. When it does not, an event is published. */
export interface Heartbeat {
  appId: string;
  name: string;
  everyMinutes: number;
  graceMinutes: number;
  status: 'up' | 'down';
  lastBeatAt: string;
  /** When it counts as missed: the last beat, plus the interval, plus the grace. */
  dueAt: string;
  createdAt: string;
}

export interface DeliveryMessage {
  /** Missing in messages queued before fair queues. */
  appId?: string;
  eventId: string;
  endpointId: string;
  seq: number;
  /** Epoch ms. SQS delays at most 15 minutes, so longer waits hop through the queue. */
  notBefore: number;
}

export interface DiagnoseMessage {
  appId: string;
  eventId: string;
  endpointId: string;
}

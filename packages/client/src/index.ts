import { randomUUID } from 'node:crypto';
import type {
  App,
  Attempt,
  Delivery,
  Diagnosis,
  Endpoint,
  Heartbeat,
  HookEvent,
  KeyAccess,
  StatsBucket,
} from '../../core/src/types.ts';

// Relative, not from the workspace: this way the build copies them and the package needs nothing else.
export { SignatureError, verify as verifyWebhook } from '../../signature/src/index.ts';
export type { App, Attempt, Delivery, Diagnosis, Heartbeat, KeyAccess, StatsBucket };

export type PublicEndpoint = Omit<Endpoint, 'secrets'>;
export type PublishedEvent = Omit<HookEvent, 'payload'> & { data: unknown };
export interface EventDetail {
  event: PublishedEvent;
  deliveries: Delivery[];
  attempts: Attempt[];
  diagnoses: Diagnosis[];
}
export interface Page<T> {
  items: T[];
  cursor?: string;
}
export interface PageQuery {
  /** 1 to 100. */
  limit?: number;
  cursor?: string;
}

export interface RossHooksOptions {
  /** Address of the API. */
  url: string;
  apiKey: string;
  /** For each request. */
  timeoutMs?: number;
  /** How many times to try again what is safe to repeat. */
  retries?: number;
  fetch?: typeof fetch;
}

export class RossHooksError extends Error {
  /** From the API, such as `idempotency_conflict`, or `unreachable` when there was no answer. */
  readonly code: string;
  readonly status?: number;
  readonly details?: unknown;
  constructor(code: string, message: string, more: { status?: number; details?: unknown } = {}) {
    super(message);
    this.name = 'RossHooksError';
    this.code = code;
    this.status = more.status;
    this.details = more.details;
  }
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const RETRYABLE = new Set([429, 500, 502, 503, 504]);
const FIRST_WAIT_MS = 250;
const MAX_WAIT_MS = 10_000;

interface Call {
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  headers?: Record<string, string>;
  /** Only for requests that change nothing when they arrive twice. */
  repeatable: boolean;
}

export class RossHooks {
  readonly #base: string;
  readonly #apiKey: string;
  readonly #timeoutMs: number;
  readonly #retries: number;
  readonly #fetch: typeof fetch;

  constructor(options: RossHooksOptions) {
    if (!URL.canParse(options.url)) throw new TypeError('ross_hooks: url is not a valid URL');
    const url = new URL(options.url);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) {
      throw new TypeError('ross_hooks: url must use https, or the API key would travel in clear');
    }
    if (!options.apiKey) throw new TypeError('ross_hooks: apiKey is missing');
    this.#base = url.href.replace(/\/+$/, '');
    this.#apiKey = options.apiKey;
    this.#timeoutMs = options.timeoutMs ?? 10_000;
    this.#retries = options.retries ?? 3;
    this.#fetch = options.fetch ?? fetch;
  }

  /**
   * Publishes an event. It is safe to retry: every attempt carries the same idempotency key, so
   * the event is created once. Give your own key, such as `invoice-42-paid`, to also cover the
   * case where your process restarts and publishes it again.
   */
  publish(
    type: string,
    data: unknown,
    options: { idempotencyKey?: string } = {},
  ): Promise<{ id: string; createdAt: string; duplicate: boolean }> {
    return this.#call('POST', '/v1/events', {
      // JSON has no undefined: without this the API would say that data is missing.
      body: { type, data: data ?? null },
      headers: { 'idempotency-key': options.idempotencyKey ?? randomUUID() },
      repeatable: true,
    });
  }

  me(): Promise<{ app: App; access: KeyAccess }> {
    return this.#get('/v1/me');
  }

  listEvents(query: PageQuery = {}): Promise<Page<PublishedEvent>> {
    return this.#get('/v1/events', { ...query });
  }

  getEvent(id: string): Promise<EventDetail> {
    return this.#get(`/v1/events/${encodeURIComponent(id)}`);
  }

  /** Deliveries that ran out of attempts, newest first. */
  listFailed(query: PageQuery = {}): Promise<Page<Delivery>> {
    return this.#get('/v1/deliveries/dead', { ...query });
  }

  async listEndpoints(): Promise<PublicEndpoint[]> {
    return (await this.#get<{ items: PublicEndpoint[] }>('/v1/endpoints')).items;
  }

  /** One bucket per UTC hour, for the last 1 to 168 hours. */
  async stats(hours = 24): Promise<StatsBucket[]> {
    return (await this.#get<{ buckets: StatsBucket[] }>('/v1/stats', { hours })).buckets;
  }

  /**
   * Says that a job is alive. If the next beat is late, ross_hooks publishes `heartbeat.missed`,
   * and `heartbeat.recovered` when it comes back. The first call creates it.
   */
  async beat(
    name: string,
    schedule: { everyMinutes: number; graceMinutes?: number },
  ): Promise<Heartbeat> {
    const path = `/v1/heartbeats/${encodeURIComponent(name)}`;
    const call = { body: schedule, repeatable: true };
    return (await this.#call<{ heartbeat: Heartbeat }>('POST', path, call)).heartbeat;
  }

  async listHeartbeats(): Promise<Heartbeat[]> {
    return (await this.#get<{ items: Heartbeat[] }>('/v1/heartbeats')).items;
  }

  /** Sends a finished delivery again. */
  async replay(eventId: string, endpointId: string): Promise<Delivery> {
    const path = `/v1/events/${encodeURIComponent(eventId)}/deliveries/${encodeURIComponent(endpointId)}/replay`;
    return (await this.#call<{ delivery: Delivery }>('POST', path, { repeatable: false })).delivery;
  }

  /** Sends up to 100 failed deliveries again, to active endpoints only. */
  replayFailed(
    options: { endpointId?: string } = {},
  ): Promise<{ replayed: number; hasMore: boolean }> {
    const body = { endpointId: options.endpointId };
    return this.#call('POST', '/v1/deliveries/dead/replay', { body, repeatable: false });
  }

  #get<T>(path: string, query?: Call['query']): Promise<T> {
    return this.#call('GET', path, { query, repeatable: true });
  }

  async #call<T>(method: string, path: string, call: Call): Promise<T> {
    const url = new URL(this.#base + path);
    for (const [name, value] of Object.entries(call.query ?? {})) {
      if (value !== undefined) url.searchParams.set(name, String(value));
    }
    const init: RequestInit = {
      method,
      headers: {
        authorization: `Bearer ${this.#apiKey}`,
        ...(call.body !== undefined && { 'content-type': 'application/json' }),
        ...call.headers,
      },
      body: call.body === undefined ? undefined : JSON.stringify(call.body),
      // Following a redirect could hand the key to another site.
      redirect: 'error',
    };

    for (let attempt = 0; ; attempt++) {
      const last = !call.repeatable || attempt >= this.#retries;
      let response: Response;
      let text: string;
      try {
        const signal = AbortSignal.timeout(this.#timeoutMs);
        response = await this.#fetch(url, { ...init, signal });
        text = await response.text();
      } catch (error) {
        if (last) {
          throw new RossHooksError('unreachable', `ross_hooks did not answer: ${String(error)}`);
        }
        await wait(attempt);
        continue;
      }
      const body = parse(text);
      if (response.ok && body !== undefined) return body as T;
      if (last || !RETRYABLE.has(response.status)) throw errorFrom(response, body);
      await wait(attempt, Number(response.headers.get('retry-after')) * 1000);
    }
  }
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function errorFrom({ ok, status }: Response, body: unknown): RossHooksError {
  if (ok) return new RossHooksError('bad_answer', 'the answer is not from ross_hooks', { status });
  // API Gateway answers some errors itself, without a code.
  const error = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)
    ?.error;
  return new RossHooksError(
    error?.code ?? `http_${status}`,
    error?.message ?? `ross_hooks answered ${status}`,
    { status, details: error?.details },
  );
}

/** Doubles each time, with jitter so that many clients do not come back at the same moment. */
function wait(attempt: number, askedMs = 0): Promise<void> {
  const backoff = FIRST_WAIT_MS * 2 ** attempt * (0.5 + Math.random() / 2);
  const ms = Math.min(MAX_WAIT_MS, Math.max(backoff, askedMs || 0));
  return new Promise((resolve) => setTimeout(resolve, ms));
}

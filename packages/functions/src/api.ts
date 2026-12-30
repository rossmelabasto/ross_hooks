import {
  type App,
  type Delivery,
  type Endpoint,
  type EndpointSecret,
  type HookEvent,
  type KeyAccess,
  rejectUrl,
} from '@ross-hooks/core';
import { generateSecret } from '@ross-hooks/signature';
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { z } from 'zod';
import type { Deps } from './env.ts';
import { receiveBeat } from './heartbeats.ts';
import { log } from './log.ts';

// DynamoDB items stop at 400 KB; this leaves room for the rest of the item.
const MAX_BODY_BYTES = 256 * 1024;
const SECRET_OVERLAP_MS = 24 * 60 * 60 * 1000;
const MAX_ENDPOINTS = 50;
const MAX_BULK_REPLAY = 100;
const MAX_SECRETS = 5;
const MAX_HEARTBEATS = 50;

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const notFound = (what: string) => new HttpError(404, 'not_found', `${what} not found`);

const eventType = z
  .string()
  .max(128)
  .regex(/^[a-zA-Z0-9_-]+(\.[a-zA-Z0-9_-]+)*$/, 'use dot-separated names, like invoice.paid');
const eventPattern = z
  .string()
  .max(128)
  .regex(/^(\*|[a-zA-Z0-9_-]+(\.[a-zA-Z0-9_-]+)*(\.\*)?)$/, 'use a type, a prefix.* or *');

const publishBody = z.strictObject({ type: eventType, data: z.json() });
const endpointBody = z.strictObject({
  url: z.string().max(2048),
  description: z.string().max(200).default(''),
  eventTypes: z.array(eventPattern).min(1).max(50).default(['*']),
});
const endpointPatch = z
  .strictObject({
    url: z.string().max(2048),
    description: z.string().max(200),
    eventTypes: z.array(eventPattern).min(1).max(50),
    status: z.enum(['active', 'paused']),
  })
  .partial();
const beatBody = z.strictObject({
  everyMinutes: z.number().int().min(5).max(43_200),
  // How late it can be. The check runs every 5 minutes, so less would not make it faster.
  graceMinutes: z.number().int().min(0).max(1440).default(10),
});
const bulkReplayBody = z.strictObject({ endpointId: z.string().max(64).optional() });
const pageQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(200).optional(),
});
const statsQuery = z.object({ hours: z.coerce.number().int().min(1).max(168).default(24) });

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new HttpError(
    422,
    'invalid_request',
    'the request is not valid',
    result.error.issues.map(({ path, message }) => ({ path: path.join('.'), message })),
  );
}

const publicEndpoint = ({ secrets: _secrets, ...endpoint }: Endpoint) => endpoint;
const publicEvent = ({ payload, ...event }: HookEvent) => ({
  ...event,
  data: (JSON.parse(payload) as { data: unknown }).data,
});

interface Context {
  app: App;
  access: KeyAccess;
  params: Record<string, string>;
  query: Record<string, string | undefined>;
  headers: Record<string, string | undefined>;
  body: () => unknown;
}
type Reply = { status: number; body?: unknown };
type Handler = (ctx: Context) => Promise<Reply>;

export function createApi(deps: Deps) {
  const { store, config } = deps;

  const checkUrl = (url: string) => {
    const reason = rejectUrl(url, config.allowPrivateTargets);
    if (reason) {
      throw new HttpError(422, 'invalid_request', 'the request is not valid', [
        { path: 'url', message: reason },
      ]);
    }
  };
  const endpointOf = async ({ app, params }: Context) => {
    const endpoint = await store.getEndpoint(app.id, params.id!);
    if (!endpoint) throw notFound('endpoint');
    return endpoint;
  };

  const routes: Record<string, Handler> = {
    'GET /v1/me': async ({ app, access }) => ({ status: 200, body: { app, access } }),

    'POST /v1/events': async ({ app, body, headers }) => {
      const input = parse(publishBody, body());
      const idempotencyKey = headers['idempotency-key'];
      if (idempotencyKey !== undefined && !/^[\x21-\x7e]{1,128}$/.test(idempotencyKey)) {
        throw new HttpError(422, 'invalid_request', 'the request is not valid', [
          { path: 'idempotency-key', message: 'use 1 to 128 printable characters, no spaces' },
        ]);
      }
      const result = await store.publish(app.id, { ...input, idempotencyKey });
      if (result.kind === 'conflict') {
        throw new HttpError(
          409,
          'idempotency_conflict',
          'this idempotency key was already used with different content',
        );
      }
      const duplicate = result.kind === 'duplicate';
      return {
        status: duplicate ? 200 : 202,
        body: { id: result.event.id, createdAt: result.event.createdAt, duplicate },
      };
    },
    'GET /v1/events': async ({ app, query }) => {
      const { limit, cursor } = parse(pageQuery, query);
      const page = await store.listEvents(app.id, limit, cursor);
      return { status: 200, body: { ...page, items: page.items.map(publicEvent) } };
    },
    'GET /v1/events/:id': async ({ app, params }) => {
      const detail = await store.getEventDetail(app.id, params.id!);
      if (!detail) throw notFound('event');
      return { status: 200, body: { ...detail, event: publicEvent(detail.event) } };
    },
    'POST /v1/events/:id/deliveries/:endpointId/replay': async ({ app, params }) => {
      const delivery = await store.replay(app.id, params.id!, params.endpointId!);
      if (!delivery) {
        throw new HttpError(409, 'not_replayable', 'only finished deliveries can be replayed');
      }
      return { status: 202, body: { delivery } };
    },

    'GET /v1/deliveries/dead': async ({ app, query }) => {
      const { limit, cursor } = parse(pageQuery, query);
      return { status: 200, body: await store.listDead(app.id, limit, cursor) };
    },
    'POST /v1/deliveries/dead/replay': async ({ app, body }) => {
      const { endpointId } = parse(bulkReplayBody, body() ?? {});
      const endpoints = await store.listEndpoints(app.id);
      // Sending to a paused or deleted endpoint would only fail again.
      const ready = new Set(
        endpoints
          .filter(({ id, status }) => status === 'active' && (!endpointId || id === endpointId))
          .map(({ id }) => id),
      );
      const chosen: Delivery[] = [];
      let cursor: string | undefined;
      do {
        const page = await store.listDead(app.id, 100, cursor);
        chosen.push(...page.items.filter((item) => ready.has(item.endpointId)));
        cursor = page.cursor;
      } while (cursor && chosen.length < MAX_BULK_REPLAY);
      const batch = chosen.slice(0, MAX_BULK_REPLAY);
      const replayed = await Promise.all(
        batch.map((item) => store.replay(app.id, item.eventId, item.endpointId)),
      );
      return {
        status: 202,
        body: {
          replayed: replayed.filter(Boolean).length,
          hasMore: chosen.length > batch.length || cursor !== undefined,
        },
      };
    },

    'GET /v1/endpoints': async ({ app }) => ({
      status: 200,
      body: { items: (await store.listEndpoints(app.id)).map(publicEndpoint) },
    }),
    'POST /v1/endpoints': async ({ app, body }) => {
      const input = parse(endpointBody, body());
      checkUrl(input.url);
      if ((await store.listEndpoints(app.id)).length >= MAX_ENDPOINTS) {
        throw new HttpError(
          409,
          'too_many_endpoints',
          `an app can have ${MAX_ENDPOINTS} endpoints`,
        );
      }
      const endpoint = await store.createEndpoint(app.id, input);
      return {
        status: 201,
        body: { endpoint: publicEndpoint(endpoint), secret: endpoint.secrets[0]!.value },
      };
    },
    'GET /v1/endpoints/:id': async (ctx) => ({
      status: 200,
      body: { endpoint: publicEndpoint(await endpointOf(ctx)) },
    }),
    'PATCH /v1/endpoints/:id': async ({ app, params, body }) => {
      const patch = parse(endpointPatch, body());
      if (patch.url) checkUrl(patch.url);
      const endpoint = await store.updateEndpoint(app.id, params.id!, patch);
      if (!endpoint) throw notFound('endpoint');
      return { status: 200, body: { endpoint: publicEndpoint(endpoint) } };
    },
    'DELETE /v1/endpoints/:id': async ({ app, params }) => {
      if (!(await store.deleteEndpoint(app.id, params.id!))) throw notFound('endpoint');
      return { status: 204 };
    },
    'GET /v1/endpoints/:id/secret': async (ctx) => ({
      status: 200,
      body: { secret: (await endpointOf(ctx)).secrets[0]!.value },
    }),
    'POST /v1/endpoints/:id/rotate-secret': async (ctx) => {
      const endpoint = await endpointOf(ctx);
      const now = deps.now();
      const expiresAt = new Date(now + SECRET_OVERLAP_MS).toISOString();
      const secret: EndpointSecret = {
        value: generateSecret(),
        createdAt: new Date(now).toISOString(),
      };
      const [current, ...older] = endpoint.secrets;
      // Rotating twice in a day must not cut short the overlap promised the first time.
      const stillValid = older.filter((old) => Date.parse(old.expiresAt ?? '') > now);
      const secrets = [secret, { ...current!, expiresAt }, ...stillValid];
      if (secrets.length > MAX_SECRETS) {
        throw new HttpError(409, 'too_many_secrets', 'wait for an older secret to expire');
      }
      await store.updateEndpoint(ctx.app.id, endpoint.id, { secrets });
      return { status: 200, body: { secret: secret.value, previousExpiresAt: expiresAt } };
    },
    'POST /v1/endpoints/:id/test': async (ctx) => {
      const endpoint = await endpointOf(ctx);
      const result = await store.publish(ctx.app.id, {
        type: 'webhook.test',
        data: { message: 'Hello from ross_hooks', endpointId: endpoint.id },
        targetEndpointId: endpoint.id,
      });
      return { status: 202, body: { id: result.kind === 'conflict' ? '' : result.event.id } };
    },

    'GET /v1/heartbeats': async ({ app }) => ({
      status: 200,
      body: { items: await store.listHeartbeats(app.id) },
    }),
    'POST /v1/heartbeats/:name': async ({ app, params, body }) => {
      const schedule = parse(beatBody, body());
      const name = params.name!;
      const known = await store.listHeartbeats(app.id);
      if (known.length >= MAX_HEARTBEATS && !known.some((item) => item.name === name)) {
        throw new HttpError(409, 'too_many_heartbeats', `an app can have ${MAX_HEARTBEATS}`);
      }
      return {
        status: 200,
        body: { heartbeat: await receiveBeat(store, app.id, name, schedule) },
      };
    },
    'DELETE /v1/heartbeats/:name': async ({ app, params }) => {
      if (!(await store.deleteHeartbeat(app.id, params.name!))) throw notFound('heartbeat');
      return { status: 204 };
    },

    'GET /v1/stats': async ({ app, query }) => {
      const { hours } = parse(statsQuery, query);
      return { status: 200, body: { buckets: await store.stats(app.id, hours) } };
    },
  };

  const table = Object.entries(routes).map(([route, handler]) => {
    const [method, path] = route.split(' ') as [string, string];
    const fullAccess = method !== 'GET' || path.endsWith('/secret');
    return { method, segments: path.split('/'), handler, fullAccess };
  });

  function match(method: string, path: string) {
    const parts = path.replace(/\/+$/, '').split('/');
    let pathExists = false;
    for (const route of table) {
      if (route.segments.length !== parts.length) continue;
      const params: Record<string, string> = {};
      const fits = route.segments.every((segment, i) => {
        if (!segment.startsWith(':')) return segment === parts[i];
        params[segment.slice(1)] = parts[i]!;
        return /^[A-Za-z0-9_-]{1,64}$/.test(parts[i]!);
      });
      if (!fits) continue;
      if (route.method === method) return { ...route, params };
      pathExists = true;
    }
    throw pathExists
      ? new HttpError(405, 'method_not_allowed', 'method not allowed')
      : notFound('route');
  }

  async function route(event: APIGatewayProxyEventV2): Promise<Reply> {
    const { method, path } = event.requestContext.http;
    if (method === 'GET' && path === '/health') return { status: 200, body: { ok: true } };
    const { handler, params, fullAccess } = match(method, path);

    const apiKey = /^Bearer (rhk_[\w-]{32})$/.exec(event.headers.authorization ?? '')?.[1];
    const caller = apiKey ? await store.authenticate(apiKey) : undefined;
    if (!caller) throw new HttpError(401, 'unauthorized', 'missing or wrong API key');
    // Anything but an explicit `full` is read-only, so an unknown value never grants more.
    if (fullAccess && caller.access !== 'full') {
      throw new HttpError(403, 'read_only', 'this API key is read-only');
    }

    const text = event.isBase64Encoded
      ? Buffer.from(event.body ?? '', 'base64').toString('utf8')
      : (event.body ?? '');
    if (Buffer.byteLength(text) > MAX_BODY_BYTES) {
      throw new HttpError(413, 'too_large', `the body can have ${MAX_BODY_BYTES} bytes`);
    }
    const body = () => {
      if (!text) return undefined;
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new HttpError(400, 'invalid_json', 'the body is not valid JSON');
      }
    };
    const query = event.queryStringParameters ?? {};
    return handler({ ...caller, params, query, headers: event.headers, body });
  }

  return async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> => {
    const respond = ({ status, body }: Reply): APIGatewayProxyStructuredResultV2 => ({
      statusCode: status,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      body: body === undefined ? '' : JSON.stringify(body),
    });
    try {
      return respond(await route(event));
    } catch (error) {
      if (error instanceof HttpError) {
        const { status, code, message, details } = error;
        return respond({ status, body: { error: { code, message, details } } });
      }
      const requestId = event.requestContext.requestId;
      log('error', 'request failed', { requestId, error: String(error) });
      return respond({
        status: 500,
        body: { error: { code: 'internal', message: 'something went wrong', requestId } },
      });
    }
  };
}

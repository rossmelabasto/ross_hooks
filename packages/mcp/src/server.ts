import { readFileSync } from 'node:fs';
import { type CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { type Delivery, type Diagnosis, type RossHooks, RossHooksError } from 'ross-hooks';
import * as z from 'zod';
import { clean, NOTICE } from './untrusted.ts';

const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string };

const MAX_DATA_CHARS = 4000;
const MAX_ATTEMPTS = 20;
/** The API runs few functions at a time: a page of details must not take them all. */
const AT_ONCE = 3;

const INSTRUCTIONS = `ross_hooks delivers events to webhook receivers and retries when they fail.
To explain what failed, start with list_failed_deliveries: it already includes the diagnosis.
Open get_event only when the attempts or the data of one event are needed.
Times are in UTC. Tell the user the local time when you know their time zone.
${NOTICE}`;

const id = z
  .string()
  .regex(/^\w{1,64}$/)
  .describe('As returned by another tool');
const page = {
  limit: z.number().int().min(1).max(20).default(10),
  cursor: z.string().max(200).optional().describe('next_cursor of the previous page'),
};
const readOnly = { readOnlyHint: true, openWorldHint: false };

export function createServer(hooks: RossHooks, options: { allowReplays: boolean }): McpServer {
  const server = new McpServer(
    { name: 'ross_hooks', title: 'ross_hooks', version },
    { instructions: INSTRUCTIONS },
  );

  const receivers = async () =>
    new Map((await hooks.listEndpoints()).map((endpoint) => [endpoint.id, endpoint]));
  type Receivers = Awaited<ReturnType<typeof receivers>>;
  const describe = (delivery: Delivery, known: Receivers) => {
    const endpoint = known.get(delivery.endpointId);
    return {
      event_id: delivery.eventId,
      endpoint_id: delivery.endpointId,
      event_type: delivery.eventType,
      receiver: endpoint ? receiverOf(endpoint) : 'deleted',
      receiver_status: endpoint?.status ?? 'deleted',
      status: delivery.status,
      attempts: delivery.totalAttempts,
      last_status_code: delivery.lastStatusCode ?? null,
      last_error: delivery.lastError ? clean(delivery.lastError) : null,
      updated_at: delivery.updatedAt,
    };
  };

  server.registerTool(
    'list_failed_deliveries',
    {
      title: 'List failed deliveries',
      description:
        'Deliveries that ran out of attempts and were not sent again, newest first, each with the reason. Use it for questions such as what failed today and why. updated_at is when it gave up.',
      inputSchema: z.object(page),
      annotations: readOnly,
    },
    ({ limit, cursor }) =>
      answer(async () => {
        const [failed, known] = await Promise.all([
          hooks.listFailed({ limit, cursor }),
          receivers(),
        ]);
        const deliveries = await inGroups(failed.items, async (delivery) => {
          // The reason lives with the event. Without it the failure is still worth showing.
          const detail = await hooks.getEvent(delivery.eventId).catch(() => undefined);
          const diagnosis = detail?.diagnoses.find((d) => d.endpointId === delivery.endpointId);
          return { ...describe(delivery, known), diagnosis: diagnosis ? explain(diagnosis) : null };
        });
        return { deliveries, next_cursor: failed.cursor ?? null };
      }),
  );

  server.registerTool(
    'get_event',
    {
      title: 'Open an event',
      description:
        'One event with its data, its deliveries, the latest attempts and the diagnoses. Use it for the full story of one event.',
      inputSchema: z.object({ event_id: id }),
      annotations: readOnly,
    },
    ({ event_id }) =>
      answer(async () => {
        const [detail, known] = await Promise.all([hooks.getEvent(event_id), receivers()]);
        const { event, deliveries, attempts, diagnoses } = detail;
        const latest = [...attempts]
          .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
          .slice(-MAX_ATTEMPTS);
        return {
          event_id: event.id,
          type: event.type,
          created_at: event.createdAt,
          data: clean(JSON.stringify(event.data) ?? 'null', MAX_DATA_CHARS),
          deliveries: deliveries.map((delivery) => describe(delivery, known)),
          attempts_shown: `${latest.length} of ${attempts.length}`,
          attempts: latest.map((attempt) => ({
            endpoint_id: attempt.endpointId,
            n: attempt.n,
            started_at: attempt.startedAt,
            duration_ms: attempt.durationMs,
            outcome: attempt.outcome,
            status_code: attempt.statusCode ?? null,
            error: attempt.errorMessage ? clean(attempt.errorMessage) : null,
            answer: attempt.responseSnippet ? clean(attempt.responseSnippet) : null,
          })),
          diagnoses: diagnoses.map((d) => ({ endpoint_id: d.endpointId, ...explain(d) })),
        };
      }),
  );

  server.registerTool(
    'list_events',
    {
      title: 'List events',
      description:
        'Published events, newest first, without their data or result. Use it to find an event or to see what was published lately.',
      inputSchema: z.object(page),
      annotations: readOnly,
    },
    ({ limit, cursor }) =>
      answer(async () => {
        const events = await hooks.listEvents({ limit, cursor });
        return {
          events: events.items.map((event) => ({
            event_id: event.id,
            type: event.type,
            created_at: event.createdAt,
            deliveries: event.endpointCount ?? null,
          })),
          next_cursor: events.cursor ?? null,
        };
      }),
  );

  server.registerTool(
    'list_endpoints',
    {
      title: 'List receivers',
      description:
        'The receivers, which events each one gets and whether it is active, paused or disabled. Only the site of each address is shown, because the rest can be a secret.',
      inputSchema: z.object({}),
      annotations: readOnly,
    },
    () =>
      answer(async () => ({
        endpoints: (await hooks.listEndpoints()).map((endpoint) => ({
          endpoint_id: endpoint.id,
          receiver: receiverOf(endpoint),
          event_types: endpoint.eventTypes,
          status: endpoint.status,
          disabled_reason: endpoint.disabledReason ? clean(endpoint.disabledReason) : null,
          failures_in_a_row: endpoint.consecutiveFailures,
        })),
      })),
  );

  server.registerTool(
    'list_heartbeats',
    {
      title: 'List scheduled jobs',
      description:
        'Jobs that report when they run, such as backups: when each one was last seen, when it is due, and whether it is up or down. Use it for questions such as did the backup run.',
      inputSchema: z.object({}),
      annotations: readOnly,
    },
    () =>
      answer(async () => ({
        heartbeats: (await hooks.listHeartbeats()).map((heartbeat) => ({
          name: clean(heartbeat.name),
          status: heartbeat.status,
          last_seen_at: heartbeat.lastBeatAt,
          due_at: heartbeat.dueAt,
          every_minutes: heartbeat.everyMinutes,
        })),
      })),
  );

  server.registerTool(
    'get_stats',
    {
      title: 'Get statistics',
      description:
        'Totals of the last hours and the hours that had activity. The numbers are approximate.',
      inputSchema: z.object({ hours: z.number().int().min(1).max(168).default(24) }),
      annotations: readOnly,
    },
    ({ hours }) =>
      answer(async () => {
        const buckets = (await hooks.stats(hours)).map((bucket) => ({
          hour: bucket.hour,
          events: bucket.events,
          delivered: bucket.delivered,
          gave_up: bucket.dead,
          attempts: bucket.attempts,
          failed_attempts: bucket.failedAttempts,
        }));
        const sum = (name: Exclude<keyof (typeof buckets)[0], 'hour'>) =>
          buckets.reduce((total, bucket) => total + bucket[name], 0);
        return {
          hours,
          totals: {
            events: sum('events'),
            delivered: sum('delivered'),
            gave_up: sum('gave_up'),
            attempts: sum('attempts'),
            failed_attempts: sum('failed_attempts'),
          },
          by_hour: buckets.filter((b) => b.events + b.attempts + b.delivered + b.gave_up > 0),
        };
      }),
  );

  if (options.allowReplays) {
    const sends = { readOnlyHint: false, destructiveHint: true, openWorldHint: true };
    server.registerTool(
      'replay_delivery',
      {
        title: 'Send a delivery again',
        description:
          'Sends one finished delivery to its receiver again. Use it only when the user asks for it. The receiver acts on it, so first check that the cause of the failure is gone.',
        inputSchema: z.object({ event_id: id, endpoint_id: id }),
        annotations: sends,
      },
      ({ event_id, endpoint_id }) =>
        answer(async () => {
          const delivery = await hooks.replay(event_id, endpoint_id);
          return { event_id, endpoint_id, status: delivery.status };
        }),
    );
    server.registerTool(
      'replay_failed',
      {
        title: 'Send all failed deliveries again',
        description:
          'Sends up to 100 failed deliveries again, to one receiver or to all the active ones. Use it only when the user asks for it, after telling them how many there are.',
        inputSchema: z.object({ endpoint_id: id.optional() }),
        annotations: sends,
      },
      ({ endpoint_id }) =>
        answer(async () => {
          const { replayed, hasMore } = await hooks.replayFailed({ endpointId: endpoint_id });
          return { replayed, has_more: hasMore };
        }),
    );
  }
  return server;
}

/** The path of a webhook address is often its password, as in Slack or Discord. */
function receiverOf({ url, description }: { url: string; description: string }): string {
  const site = URL.canParse(url) ? new URL(url).origin : 'unknown';
  return description ? `${clean(description)} (${site})` : site;
}

const explain = (diagnosis: Diagnosis) => ({
  category: clean(diagnosis.category),
  summary: clean(diagnosis.summary),
  suggested_action: clean(diagnosis.suggestedAction),
  confidence: diagnosis.confidence,
  source: diagnosis.source,
});

async function inGroups<T, R>(items: T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += AT_ONCE) {
    results.push(...(await Promise.all(items.slice(i, i + AT_ONCE).map(run))));
  }
  return results;
}

const HINTS: Record<string, string> = {
  unauthorized: 'ross_hooks rejected the API key. The user has to check it. Do not retry.',
  read_only: 'This API key can only read. The user has to give a full key. Do not retry.',
  not_found: 'There is nothing with that id.',
  not_replayable:
    'Only finished deliveries can be sent again. It may already be on its way: look with get_event.',
};

async function answer(run: () => Promise<Record<string, unknown>>): Promise<CallToolResult> {
  try {
    // JSON keeps text of others inside a string: it cannot close it and pass for another field.
    return {
      content: [{ type: 'text', text: JSON.stringify({ notice: NOTICE, ...(await run()) }) }],
    };
  } catch (error) {
    return { content: [{ type: 'text', text: problem(error) }], isError: true };
  }
}

function problem(error: unknown): string {
  if (!(error instanceof RossHooksError)) {
    console.error('[ross-hooks-mcp]', error);
    return 'The server failed in an unexpected way.';
  }
  return HINTS[error.code] ?? `ross_hooks could not answer (${error.status ?? 'no connection'}).`;
}

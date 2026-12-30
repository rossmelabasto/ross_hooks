import type { Api } from './api';
import type {
  Attempt,
  DeadPage,
  Delivery,
  Diagnosis,
  EventRow,
  Heartbeat,
  Page,
  PublicEndpoint,
  PublicEvent,
  StatsBucket,
} from './types';

/** What each screen needs, in one request. Also the only data the browser can ask for. */

export const RANGES = [24, 72, 168] as const;
export type Range = (typeof RANGES)[number];

export const EVENT_ID = /^evt_[0-9A-Z]{26}$/;
export const ENDPOINT_ID = /^ep_[0-9A-Z]{26}$/;
const CURSOR = /^[\w#]{1,200}$/;

const PAGE_SIZE = 25;
const DEAD_LIMIT = 100;
const PREVIEW_LENGTH = 140;

const query = (values: Record<string, string | number | undefined>) =>
  new URLSearchParams(
    Object.entries(values).flatMap(([k, v]) => (v === undefined ? [] : [[k, String(v)]])),
  );
const listEvents = (api: Api, limit: number, cursor?: string) =>
  api<Page<PublicEvent>>('GET', `/v1/events?${query({ limit, cursor })}`);
const listDead = (api: Api, limit: number, cursor?: string) =>
  api<DeadPage>('GET', `/v1/deliveries/dead?${query({ limit, cursor })}`);
const listEndpoints = async (api: Api) =>
  (await api<{ items: PublicEndpoint[] }>('GET', '/v1/endpoints')).items;

/** The API lists events without their result, so failures come from the dead list. */
export function eventRows(events: PublicEvent[], dead: DeadPage): EventRow[] {
  const failed = Map.groupBy(dead.items, (item) => item.eventId);
  const oldestRead = dead.cursor ? (dead.items.at(-1)?.eventId ?? '') : '';
  return events.map(({ id, type, createdAt, targetEndpointId, endpointCount, data }) => ({
    id,
    type,
    createdAt,
    isTest: targetEndpointId !== undefined,
    endpointCount,
    // Ids sort by date: an event newer than the oldest failure read is fully covered.
    failedCount: failed.get(id)?.length ?? (id > oldestRead ? 0 : undefined),
    preview: (JSON.stringify(data) ?? '').slice(0, PREVIEW_LENGTH),
  }));
}

export async function loadOverview(api: Api, hours: Range) {
  const [stats, endpoints, dead, events] = await Promise.all([
    api<{ buckets: StatsBucket[] }>('GET', `/v1/stats?hours=${hours}`),
    listEndpoints(api),
    listDead(api, DEAD_LIMIT),
    listEvents(api, 8),
  ]);
  return {
    buckets: stats.buckets,
    endpoints,
    dead: dead.items,
    moreDead: dead.cursor !== undefined,
    events: eventRows(events.items, dead),
  };
}

export async function loadEvents(api: Api, cursor?: string) {
  const [events, dead] = await Promise.all([
    listEvents(api, PAGE_SIZE, cursor),
    listDead(api, DEAD_LIMIT),
  ]);
  return { items: eventRows(events.items, dead), cursor: events.cursor };
}

export async function loadEvent(api: Api, id: string) {
  const [detail, endpoints] = await Promise.all([
    api<{
      event: PublicEvent;
      deliveries: Delivery[];
      attempts: Attempt[];
      diagnoses: Diagnosis[];
    }>('GET', `/v1/events/${id}`),
    listEndpoints(api),
  ]);
  return { ...detail, endpoints };
}

/** The API cannot filter by endpoint, so a filtered page reads up to five pages of 100. */
export async function loadFailed(api: Api, endpointId?: string, cursor?: string) {
  const endpoints = listEndpoints(api);
  let page = await listDead(api, endpointId ? DEAD_LIMIT : PAGE_SIZE, cursor);
  if (!endpointId) return { ...page, endpoints: await endpoints };
  const items: Delivery[] = [];
  for (let reads = 1; ; reads++) {
    items.push(...page.items.filter((item) => item.endpointId === endpointId));
    if (!page.cursor || items.length >= PAGE_SIZE || reads === 5) break;
    page = await listDead(api, DEAD_LIMIT, page.cursor);
  }
  return { items, cursor: page.cursor, endpoints: await endpoints };
}

export async function loadEndpoints(api: Api) {
  const [endpoints, dead] = await Promise.all([listEndpoints(api), listDead(api, DEAD_LIMIT)]);
  return { endpoints, dead: dead.items, moreDead: dead.cursor !== undefined };
}

export async function loadEndpoint(api: Api, id: string) {
  const [{ endpoint }, dead] = await Promise.all([
    api<{ endpoint: PublicEndpoint }>('GET', `/v1/endpoints/${id}`),
    listDead(api, DEAD_LIMIT),
  ]);
  return {
    endpoint,
    dead: dead.items.filter((item) => item.endpointId === id),
    moreDead: dead.cursor !== undefined,
  };
}

/** The silent ones first, then by when they are due. */
export async function loadJobs(api: Api) {
  const { items } = await api<{ items: Heartbeat[] }>('GET', '/v1/heartbeats');
  const order = ({ status, dueAt }: Heartbeat) => (status === 'down' ? '0' : '1') + dueAt;
  return { jobs: items.sort((a, b) => (order(a) < order(b) ? -1 : 1)) };
}

export type OverviewView = Awaited<ReturnType<typeof loadOverview>>;
export type EventsView = Awaited<ReturnType<typeof loadEvents>>;
export type EventView = Awaited<ReturnType<typeof loadEvent>>;
export type FailedView = Awaited<ReturnType<typeof loadFailed>>;
export type EndpointsView = Awaited<ReturnType<typeof loadEndpoints>>;
export type JobsView = Awaited<ReturnType<typeof loadJobs>>;
export type EndpointView = Awaited<ReturnType<typeof loadEndpoint>>;

type Params = Record<string, string | string[] | undefined>;
const matching = (pattern: RegExp, value: Params[string]) =>
  typeof value === 'string' && pattern.test(value) ? value : undefined;

export const cursorParam = (params: Params) => matching(CURSOR, params.cursor);
export const endpointParam = (params: Params) => matching(ENDPOINT_ID, params.endpoint);
export const rangeParam = (params: Params): Range =>
  RANGES.find((range) => String(range) === params.hours) ?? 24;

/** The allowlist of `/api/view/*`. Anything else is not forwarded. */
export function resolveView(
  path: string[],
  params: Params,
): ((api: Api) => Promise<unknown>) | undefined {
  const [name, id, ...rest] = path;
  if (rest.length > 0) return undefined;
  if (id !== undefined) {
    if (name === 'events' && EVENT_ID.test(id)) return (api) => loadEvent(api, id);
    if (name === 'endpoints' && ENDPOINT_ID.test(id)) return (api) => loadEndpoint(api, id);
    return undefined;
  }
  if (name === 'overview') return (api) => loadOverview(api, rangeParam(params));
  if (name === 'events') return (api) => loadEvents(api, cursorParam(params));
  if (name === 'failed') {
    return (api) => loadFailed(api, endpointParam(params), cursorParam(params));
  }
  if (name === 'endpoints') return loadEndpoints;
  if (name === 'jobs') return loadJobs;
  return undefined;
}

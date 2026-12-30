import { describe, expect, it, vi } from 'vitest';
import { type Api, ApiError, createApi } from '@/lib/api';
import { eventRows, loadFailed, loadJobs, resolveView } from '@/lib/views';

const ulid = (n: number) => `01MAKWBVD7DS1GFT9NBS3ZB${String(n).padStart(3, '0')}`;
const EVENT = `evt_${ulid(1)}`;
const ENDPOINT = `ep_${ulid(1)}`;

/** Records what would reach the API. */
function recorder(answer: (path: string) => unknown = () => ({ items: [], buckets: [] })) {
  const calls: string[] = [];
  const api = (async (method: string, path: string) => {
    calls.push(`${method} ${path}`);
    return answer(path);
  }) as Api;
  return { api, calls };
}

describe('the view allowlist', () => {
  it.each([
    [['me']],
    [['']],
    [['constructor']],
    [['overview', 'x']],
    [['events', '..']],
    [['events', `${EVENT}/deliveries`]],
    [['events', `${EVENT}?x=1`]],
    [['events', EVENT, 'deliveries']],
    [['events', ENDPOINT]],
    [['endpoints', ENDPOINT, 'secret']],
    [['deliveries', 'dead', 'replay']],
    [['jobs', 'nightly-backup']],
    [[]],
  ])('refuses %j', (path) => {
    expect(resolveView(path, {})).toBeUndefined();
  });

  it('only reads, and never asks for a secret', async () => {
    for (const path of [
      ['overview'],
      ['events'],
      ['events', EVENT],
      ['failed'],
      ['endpoints'],
      ['endpoints', ENDPOINT],
      ['jobs'],
    ]) {
      const { api, calls } = recorder();
      await resolveView(path, {})!(api);
      expect(calls.length).toBeGreaterThan(0);
      for (const call of calls) {
        expect(call).toMatch(/^GET \/v1\//);
        expect(call).not.toContain('secret');
      }
    }
  });

  it('drops parameters that are not valid', async () => {
    const { api, calls } = recorder();
    await resolveView(['failed'], { cursor: 'a&limit=9999', endpoint: '../me' })!(api);
    await resolveView(['overview'], { hours: '99999' })!(api);
    expect(calls).toContain('GET /v1/deliveries/dead?limit=25');
    expect(calls).toContain('GET /v1/stats?hours=24');
  });

  it('escapes the cursor', async () => {
    const { api, calls } = recorder();
    await resolveView(['failed'], { cursor: `${EVENT}#${ENDPOINT}` })!(api);
    expect(calls).toContain(`GET /v1/deliveries/dead?limit=25&cursor=${EVENT}%23${ENDPOINT}`);
  });
});

describe('eventRows', () => {
  const event = (n: number) => ({
    id: `evt_${ulid(n)}`,
    appId: 'app',
    type: 'invoice.paid',
    createdAt: '2026-12-24T12:00:00.000Z',
    endpointCount: 2,
    data: { text: 'x'.repeat(5000) },
  });
  const dead = (n: number) => ({ eventId: `evt_${ulid(n)}`, endpointId: ENDPOINT }) as never;

  it('counts failures and does not claim success beyond what was read', () => {
    const page = { items: [dead(9), dead(9), dead(5)], cursor: 'more' };
    const rows = eventRows([event(9), event(7), event(5), event(3)], page);
    expect(rows.map((row) => row.failedCount)).toEqual([2, 0, 1, undefined]);
  });
  it('sends a preview, not the payload', () => {
    const [row] = eventRows([event(1)], { items: [] });
    expect(row).toMatchObject({ failedCount: 0, isTest: false });
    expect(row!.preview.length).toBeLessThan(200);
    expect(row).not.toHaveProperty('data');
  });
});

it('reads several pages to filter failures by endpoint, and stops', async () => {
  const other = { endpointId: `ep_${ulid(2)}` };
  const { api, calls } = recorder((path) =>
    path.startsWith('/v1/endpoints')
      ? { items: [] }
      : { items: [other, { endpointId: ENDPOINT }], cursor: `evt_${ulid(1)}#x` },
  );
  const page = await loadFailed(api, ENDPOINT);
  expect(page.items).toHaveLength(5);
  expect(page.cursor).toBeDefined();
  expect(calls.filter((call) => call.includes('dead'))).toHaveLength(5);
});

describe('createApi', () => {
  it('sends the key only to the configured server and refuses redirects', async () => {
    const request = vi.fn(async () => Response.json({ ok: true }));
    await createApi('rhk_x', { base: 'http://api', request: request as never })('GET', '/v1/me');
    const [url, init] = request.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://api/v1/me');
    expect(init.redirect).toBe('error');
    expect(init.headers).toEqual({ authorization: 'Bearer rhk_x' });
  });
  it('turns every failure into an ApiError', async () => {
    const answering = (response: () => Promise<Response>) =>
      createApi('rhk_x', { base: 'http://api', request: response as never })('GET', '/v1/me');
    const body = { error: { code: 'unauthorized', message: 'missing or wrong API key' } };
    await expect(answering(async () => Response.json(body, { status: 401 }))).rejects.toMatchObject(
      { status: 401, code: 'unauthorized' },
    );
    await expect(
      answering(async () => new Response('<html>', { status: 502 })),
    ).rejects.toMatchObject({ status: 502, details: [] });
    await expect(
      answering(async () => {
        throw new TypeError('connection refused');
      }),
    ).rejects.toBeInstanceOf(ApiError);
  });
});

describe('a busy API', () => {
  const answering = (...statuses: number[]) =>
    vi.fn(async () => new Response('{}', { status: statuses.shift() ?? 200 }));
  const call = (request: ReturnType<typeof answering>, method: 'GET' | 'POST') =>
    createApi('rhk_x', { base: 'http://api', request: request as never })(method, '/v1/events');

  it('is asked again for reads', async () => {
    const request = answering(503, 429, 200);
    await expect(call(request, 'GET')).resolves.toEqual({});
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('gives up after two retries, and never repeats a change', async () => {
    const reads = answering(503, 503, 503);
    await expect(call(reads, 'GET')).rejects.toMatchObject({ status: 503 });
    const change = answering(503);
    await expect(call(change, 'POST')).rejects.toMatchObject({ status: 503 });
    expect([reads, change].map((r) => r.mock.calls.length)).toEqual([3, 1]);
  });
});

it('puts the silent jobs first, then the ones that are due sooner', async () => {
  const items = [
    { name: 'tomorrow', status: 'up', dueAt: '2026-12-31T00:00:00Z' },
    { name: 'soon', status: 'up', dueAt: '2026-12-30T00:00:00Z' },
    { name: 'silent', status: 'down', dueAt: '2026-12-29T00:00:00Z' },
  ];
  const { jobs } = await loadJobs(recorder(() => ({ items })).api);
  expect(jobs.map((job) => job.name)).toEqual(['silent', 'soon', 'tomorrow']);
});

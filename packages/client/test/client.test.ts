import { generateSecret, sign } from '@ross-hooks/signature';
import { RossHooks, RossHooksError, SignatureError, verifyWebhook } from 'ross-hooks';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Answer = { status: number; body?: unknown; headers?: Record<string, string> } | Error;

function connect(...answers: Answer[]) {
  const requests: { url: URL; init: RequestInit & { headers: Record<string, string> } }[] = [];
  const hooks = new RossHooks({
    url: 'https://hooks.example.com/',
    apiKey: 'rhk_test',
    fetch: (async (url: URL, init: never) => {
      requests.push({ url, init });
      const answer = answers[Math.min(requests.length, answers.length) - 1]!;
      if (answer instanceof Error) throw answer;
      const body = answer.body === undefined ? 'not json' : JSON.stringify(answer.body);
      return new Response(body, { status: answer.status, headers: answer.headers });
    }) as unknown as typeof fetch,
  });
  return { hooks, requests };
}
const accepted = { status: 202, body: { id: 'ev_1', createdAt: 'now', duplicate: false } };
const failure = async (promise: Promise<unknown>) => {
  const settled = promise.catch((error: unknown) => error);
  await vi.runAllTimersAsync();
  return (await settled) as RossHooksError;
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('publish', () => {
  it('sends the event with the key of the app', async () => {
    const { hooks, requests } = connect(accepted);
    await expect(hooks.publish('invoice.paid', { total: 10 })).resolves.toMatchObject({
      id: 'ev_1',
    });
    const [{ url, init }] = requests as [(typeof requests)[0]];
    expect(url.href).toBe('https://hooks.example.com/v1/events');
    expect(init.headers.authorization).toBe('Bearer rhk_test');
    expect(init.redirect).toBe('error');
    expect(JSON.parse(init.body as string)).toEqual({ type: 'invoice.paid', data: { total: 10 } });
  });

  it.each<[string, Answer]>([
    ['a busy API', { status: 503, body: { message: 'Service Unavailable' } }],
    ['a dropped connection', new TypeError('fetch failed')],
  ])('retries after %s, always with the same idempotency key', async (_, problem) => {
    const { hooks, requests } = connect(problem, problem, accepted);
    const result = hooks.publish('a.b', 1);
    await vi.runAllTimersAsync();
    await expect(result).resolves.toMatchObject({ id: 'ev_1' });
    const used = requests.map(({ init }) => init.headers['idempotency-key']);
    expect(used).toHaveLength(3);
    expect(new Set(used).size).toBe(1);
    expect(used[0]).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('uses a new key for each event, or the one it is given', async () => {
    const { hooks, requests } = connect(accepted);
    await hooks.publish('a.b', 1);
    await hooks.publish('a.b', 1);
    await hooks.publish('a.b', 1, { idempotencyKey: 'mine' });
    const [one, two, three] = requests.map(({ init }) => init.headers['idempotency-key']);
    expect(one).not.toBe(two);
    expect(three).toBe('mine');
  });

  it('waits as long as the API asks', async () => {
    const { hooks, requests } = connect(
      { status: 429, body: {}, headers: { 'retry-after': '5' } },
      accepted,
    );
    const result = hooks.publish('a.b', 1);
    await vi.advanceTimersByTimeAsync(4900);
    expect(requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(requests).toHaveLength(2);
    await result;
  });

  it('does not repeat a request that is wrong, and says why', async () => {
    const error = { code: 'invalid_request', message: 'not valid', details: [{ path: 'type' }] };
    const { hooks, requests } = connect({ status: 422, body: { error } });
    const thrown = await failure(hooks.publish('bad type', 1));
    expect(thrown).toBeInstanceOf(RossHooksError);
    expect(thrown).toMatchObject({ ...error, status: 422 });
    expect(requests).toHaveLength(1);
  });

  it('gives up after four attempts', async () => {
    const { hooks, requests } = connect(new TypeError('fetch failed'));
    expect(await failure(hooks.publish('a.b', 1))).toMatchObject({ code: 'unreachable' });
    expect(requests).toHaveLength(4);
  });
});

it('never repeats a replay: the first one may have worked', async () => {
  const { hooks, requests } = connect({ status: 503, body: {} });
  expect(await failure(hooks.replay('ev_1', 'ep_1'))).toMatchObject({ code: 'http_503' });
  expect(await failure(hooks.replayFailed())).toMatchObject({ code: 'http_503' });
  expect(requests).toHaveLength(2);
});

it('notices when the address is not ross_hooks', async () => {
  const { hooks } = connect({ status: 200 });
  expect(await failure(hooks.me())).toMatchObject({ code: 'bad_answer' });
});

it('refuses to send the key without encryption, except to this computer', () => {
  const create = (url: string) => () => new RossHooks({ url, apiKey: 'k' });
  expect(create('http://hooks.example.com')).toThrow('https');
  expect(create('nope')).toThrow('not a valid URL');
  expect(create('http://127.0.0.1:14000')).not.toThrow();
});

it('checks the webhooks that ross_hooks signs', () => {
  const secret = generateSecret();
  const headers = { ...sign([secret], 'ev_1', Math.floor(Date.now() / 1000), '{}') };
  expect(verifyWebhook(secret, headers, '{}').id).toBe('ev_1');
  expect(() => verifyWebhook(secret, headers, '{"changed":1}')).toThrow(SignatureError);
});

import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const script = join(import.meta.dirname, '../ross-hooks-report');
let requests: { path: string; auth?: string; key?: string; body: unknown }[];
let dir: string;
let server: ReturnType<typeof createServer>;

beforeEach(async () => {
  requests = [];
  server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const key = req.headers['idempotency-key'] as string | undefined;
    const auth = req.headers.authorization;
    requests.push({ path: req.url!, auth, key, body: JSON.parse(body) });
    res.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  dir = mkdtempSync(join(tmpdir(), 'ross-hooks-report-'));
  writeFileSync(join(dir, 'url'), `http://127.0.0.1:${(server.address() as AddressInfo).port}\n`);
  writeFileSync(join(dir, 'key'), 'rhk_test\n');
  writeFileSync(join(dir, 'jobs'), 'nightly-backup 1440 120\nnightly 60 5\n');
});
afterEach(() => new Promise((resolve) => server.close(resolve)));

const run = (args: string[], env = {}) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    const options = { env: { ...process.env, ROSS_HOOKS_DIR: dir, ...env } };
    execFile(script, args, options, (error, stdout) =>
      resolve({ code: error ? Number(error.code) : 0, out: stdout }),
    );
  });

it('gives a beat with the schedule of exactly that job', async () => {
  expect((await run(['ok', 'nightly'])).code).toBe(0);
  expect((await run(['ok', 'nightly-backup'])).code).toBe(0);
  expect(requests).toMatchObject([
    { path: '/v1/heartbeats/nightly', body: { everyMinutes: 60, graceMinutes: 5 } },
    {
      path: '/v1/heartbeats/nightly-backup',
      auth: 'Bearer rhk_test',
      body: { everyMinutes: 1440, graceMinutes: 120 },
    },
  ]);
});

it('says nothing about a job without schedule that went well', async () => {
  expect((await run(['ok', 'other'])).code).toBe(0);
  expect(requests).toEqual([]);
});

it('reports a failure with the same key all day', async () => {
  await run(['failed', 'other']);
  await run(['failed', 'other']);
  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatchObject({
    path: '/v1/events',
    body: { type: 'job.failed', data: { project: 'other' } },
  });
  expect(requests[0]!.key).toMatch(/^job-failed-.+-other-\d{4}-\d\d-\d\d$/);
  expect(requests[1]).toEqual(requests[0]);
});

it('uses the other way out when ross_hooks rejects the event', async () => {
  server.removeAllListeners('request');
  server.on('request', (_req, res) => res.writeHead(401).end('{}'));
  // Without waiting for the retries of curl, which has its own tests.
  writeFileSync(join(dir, 'curl'), '#!/bin/sh\ncat >/dev/null\nexit 22\n', { mode: 0o755 });
  const { code, out } = await run(['failed', 'other'], {
    PATH: `${dir}:${process.env.PATH}`,
    ROSS_HOOKS_FALLBACK: 'echo',
  });
  expect(code).toBe(1);
  expect(out).toContain('other failed on');
});

it('refuses names that could break the request', async () => {
  expect((await run(['failed', 'a"b'])).code).toBe(2);
  expect((await run(['nope', 'job'])).code).toBe(2);
  expect(requests).toEqual([]);
});

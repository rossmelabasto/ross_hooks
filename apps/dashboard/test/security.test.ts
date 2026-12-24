import { execFileSync } from 'node:child_process';
import { generateSecret, sign } from '@ross-hooks/signature';
import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy } from '@/lib/csp';
import { isSameOrigin } from '@/lib/same-origin';
import { API_KEY_PATTERN, sessionCookieOptions } from '@/lib/session-cookie';
import { NODE_SNIPPET, PYTHON_SNIPPET } from '@/lib/snippets';

it('keeps the key in a cookie that scripts and other sites cannot use', () => {
  expect(sessionCookieOptions(true)).toMatchObject({
    httpOnly: true,
    sameSite: 'lax',
    secure: true,
    path: '/',
  });
  expect(sessionCookieOptions(false).secure).toBe(false);
});

it('only accepts keys that fit in a header', () => {
  expect(API_KEY_PATTERN.test(`rhk_${'a'.repeat(32)}`)).toBe(true);
  expect(API_KEY_PATTERN.test(`rhk_${'a'.repeat(32)}\r\nx: y`)).toBe(false);
});

describe('isSameOrigin', () => {
  const check = (headers: Record<string, string>) => isSameOrigin(new Headers(headers));
  const host = 'hooks.example.com';
  it('accepts the dashboard itself, also behind a proxy', () => {
    expect(check({ host, origin: `https://${host}` })).toBe(true);
    expect(
      check({ host: 'internal:3000', 'x-forwarded-host': host, origin: `https://${host}` }),
    ).toBe(true);
  });
  it('refuses other sites and requests that do not say where they come from', () => {
    expect(check({ host, origin: 'https://evil.example' })).toBe(false);
    expect(check({ host, origin: `https://${host}`, 'sec-fetch-site': 'same-site' })).toBe(false);
    expect(check({ host, origin: 'null' })).toBe(false);
    expect(check({ host })).toBe(false);
  });
});

it('only allows unsafe script and style sources in development', () => {
  expect(contentSecurityPolicy('abc', false)).not.toContain('unsafe');
  expect(contentSecurityPolicy('abc', false)).toContain("frame-ancestors 'none'");
  expect(contentSecurityPolicy('abc', true)).toContain("'unsafe-eval'");
});

describe('the snippets people copy', () => {
  const secret = generateSecret();
  const old = generateSecret();
  const body = '{"id":"evt_1","data":{"name":"José"}}';
  const now = Math.floor(Date.now() / 1000);
  const headers = { ...sign([secret, old], 'evt_1', now, body) };
  const cases: [string, Record<string, string>, string, boolean][] = [
    [secret, headers, body, true],
    [old, headers, body, true],
    [generateSecret(), headers, body, false],
    [secret, headers, `${body} `, false],
    [secret, { ...sign([secret], 'evt_1', now - 600, body) }, body, false],
    [secret, {}, body, false],
  ];

  it('verify in Node', async () => {
    const url = `data:text/javascript,${encodeURIComponent(NODE_SNIPPET)}`;
    const { verifyWebhook } = await import(/* @vite-ignore */ url);
    for (const [key, given, raw, expected] of cases) {
      expect(verifyWebhook(key, given, raw)).toBe(expected);
    }
  });

  const python = (() => {
    try {
      execFileSync('python3', ['--version']);
      return true;
    } catch {
      return false;
    }
  })();
  it.runIf(python)('verify in Python', () => {
    const script = `${PYTHON_SNIPPET}
import json, sys
print(json.dumps([verify_webhook(k, h, b.encode()) for k, h, b, _ in json.load(sys.stdin)]))`;
    const output = execFileSync('python3', ['-c', script], { input: JSON.stringify(cases) });
    expect(JSON.parse(String(output))).toEqual(cases.map(([, , , expected]) => expected));
  });
});

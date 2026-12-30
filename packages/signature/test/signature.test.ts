import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { generateSecret, type SignatureError, sign, verify } from '../src/index.ts';

const secret = generateSecret();
const now = 1_800_000_000;
const body = '{"id":"evt_1"}';

const reasonOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return (error as SignatureError).reason;
  }
  return 'accepted';
};

describe('signature', () => {
  it('matches the example published in the Standard Webhooks spec', () => {
    const headers = sign(
      ['whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'],
      'msg_p5jXN8AQM9LWM0D4loKWxJek',
      1614265330,
      '{"test": 2432232314}',
    );
    expect(headers['webhook-signature']).toBe('v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=');
  });

  it('accepts what it signed, with plain or Fetch headers', () => {
    const headers = sign([secret], 'evt_1', now, body);
    expect(verify(secret, { ...headers }, body, { now })).toEqual({ id: 'evt_1', timestamp: now });
    expect(verify(secret, new Headers({ ...headers }), body, { now }).id).toBe('evt_1');
  });

  it('accepts either secret during a rotation', () => {
    const next = generateSecret();
    const headers = { ...sign([next, secret], 'evt_1', now, body) };
    expect(verify(secret, headers, body, { now }).id).toBe('evt_1');
    expect(verify(next, headers, body, { now }).id).toBe('evt_1');
  });

  it('rejects changed content, wrong secrets, old messages and missing headers', () => {
    const headers = { ...sign([secret], 'evt_1', now, body) };
    expect(reasonOf(() => verify(secret, headers, `${body} `, { now }))).toBe('mismatch');
    expect(reasonOf(() => verify(generateSecret(), headers, body, { now }))).toBe('mismatch');
    expect(
      reasonOf(() => verify(secret, { ...headers, 'webhook-id': 'evt_2' }, body, { now })),
    ).toBe('mismatch');
    expect(reasonOf(() => verify(secret, headers, body, { now: now + 301 }))).toBe('too_old');
    expect(reasonOf(() => verify(secret, headers, body, { now: now - 301 }))).toBe('too_new');
    expect(reasonOf(() => verify(secret, {}, body, { now }))).toBe('missing_headers');
    expect(
      reasonOf(() => verify(secret, { ...headers, 'webhook-timestamp': '1e9' }, body, { now })),
    ).toBe('bad_timestamp');
  });

  it.each(['', 'whsec_', 'whsec_%%'])('refuses the empty secret %j, even to sign', (empty) => {
    const forged = {
      'webhook-id': 'evt_1',
      'webhook-timestamp': String(now),
      'webhook-signature': `v1,${createHmac('sha256', '').update(`evt_1.${now}.${body}`).digest('base64')}`,
    };
    expect(() => verify(empty, forged, body, { now })).toThrow('the webhook secret is empty');
    expect(() => sign([empty], 'evt_1', now, body)).toThrow('the webhook secret is empty');
  });
});

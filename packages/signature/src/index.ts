import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const SECRET_PREFIX = 'whsec_';
export const DEFAULT_TOLERANCE_SECONDS = 5 * 60;

export interface SignedHeaders {
  'webhook-id': string;
  'webhook-timestamp': string;
  'webhook-signature': string;
}

export class SignatureError extends Error {
  readonly reason: 'missing_headers' | 'bad_timestamp' | 'too_old' | 'too_new' | 'mismatch';
  constructor(reason: SignatureError['reason']) {
    super(`webhook signature rejected: ${reason}`);
    this.name = 'SignatureError';
    this.reason = reason;
  }
}

export function generateSecret(): string {
  return SECRET_PREFIX + randomBytes(24).toString('base64');
}

function hmac(secret: string, id: string, timestamp: number, body: string): Buffer {
  const key = Buffer.from(secret.replace(SECRET_PREFIX, ''), 'base64');
  // Anybody can sign with an empty key. It is a mistake of whoever set up the receiver and not of
  // the sender, so it is not a SignatureError.
  if (key.length === 0) throw new Error('the webhook secret is empty');
  return createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest();
}

/** Signs with every given secret, so receivers keep working while a secret is being rotated. */
export function sign(
  secrets: readonly string[],
  id: string,
  timestamp: number,
  body: string,
): SignedHeaders {
  return {
    'webhook-id': id,
    'webhook-timestamp': String(timestamp),
    'webhook-signature': secrets
      .map((secret) => `v1,${hmac(secret, id, timestamp, body).toString('base64')}`)
      .join(' '),
  };
}

type HeaderSource = Headers | Record<string, string | string[] | undefined>;

function readHeader(headers: HeaderSource, name: string): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/** Throws SignatureError unless the raw body was signed with `secret` recently enough. */
export function verify(
  secret: string,
  headers: HeaderSource,
  rawBody: string,
  options: { toleranceSeconds?: number; now?: number } = {},
): { id: string; timestamp: number } {
  const id = readHeader(headers, 'webhook-id');
  const rawTimestamp = readHeader(headers, 'webhook-timestamp');
  const signatures = readHeader(headers, 'webhook-signature');
  if (!id || !rawTimestamp || !signatures) throw new SignatureError('missing_headers');

  if (!/^\d+$/.test(rawTimestamp)) throw new SignatureError('bad_timestamp');
  const timestamp = Number(rawTimestamp);
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const tolerance = options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  if (now - timestamp > tolerance) throw new SignatureError('too_old');
  if (timestamp - now > tolerance) throw new SignatureError('too_new');

  const expected = hmac(secret, id, timestamp, rawBody);
  for (const candidate of signatures.split(' ')) {
    const [version, encoded] = candidate.split(',');
    if (version !== 'v1' || !encoded) continue;
    const received = Buffer.from(encoded, 'base64');
    if (received.length === expected.length && timingSafeEqual(received, expected)) {
      return { id, timestamp };
    }
  }
  throw new SignatureError('mismatch');
}

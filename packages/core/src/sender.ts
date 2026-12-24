import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { guardedLookup, isPublicAddress } from './address-guard.ts';
import { parseRetryAfter } from './retry.ts';
import type { ErrorKind } from './types.ts';

const SNIPPET_BYTES = 1024;

export interface SendResult {
  durationMs: number;
  statusCode?: number;
  errorKind?: ErrorKind;
  errorMessage?: string;
  responseSnippet?: string;
  retryAfterSeconds?: number;
}

export interface SendOptions {
  timeoutMs: number;
  /** Local development only. */
  allowPrivate?: boolean;
}

function kindOf(error: NodeJS.ErrnoException): ErrorKind {
  const code = error.code ?? '';
  if (code === 'BLOCKED_ADDRESS') return 'blocked_address';
  // The code depends on the system: Lambda reports an unknown host as EBUSY.
  if (error.syscall === 'getaddrinfo') return 'dns';
  if (/CERT|TLS|SSL|EPROTO|SELF_SIGNED|UNABLE_TO/.test(code)) return 'tls';
  if (/^(ECONN|EPIPE|EHOST|ENET|ETIMEDOUT|HPE_)/.test(code)) return 'connection';
  return 'unknown';
}

/** POSTs once. Never throws, and never follows redirects: they could lead to a private address. */
export function send(
  target: string,
  headers: Record<string, string>,
  body: string,
  options: SendOptions,
): Promise<SendResult> {
  const url = new URL(target);
  const startedAt = performance.now();
  const elapsed = () => Math.round(performance.now() - startedAt);

  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!options.allowPrivate && isIP(host) && !isPublicAddress(host)) {
    return Promise.resolve({
      durationMs: 0,
      errorKind: 'blocked_address',
      errorMessage: `refusing to connect to ${host}`,
    });
  }

  return new Promise((resolve) => {
    let settled = false;
    const settle = (result: Omit<SendResult, 'durationMs'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ durationMs: elapsed(), ...result });
    };

    const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      {
        method: 'POST',
        agent: false,
        ...(options.allowPrivate ? {} : { lookup: guardedLookup }),
        headers: {
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(body)),
          'user-agent': 'ross-hooks/1',
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const done = () => {
          const statusCode = res.statusCode ?? 0;
          const ok = statusCode >= 200 && statusCode < 300;
          settle({
            statusCode,
            errorKind: ok ? undefined : 'http_status',
            errorMessage: ok ? undefined : `HTTP ${statusCode}`,
            responseSnippet:
              Buffer.concat(chunks).subarray(0, SNIPPET_BYTES).toString('utf8') || undefined,
            retryAfterSeconds: parseRetryAfter(res.headers['retry-after']),
          });
        };
        res.on('data', (chunk: Buffer) => {
          chunks.push(chunk);
          size += chunk.length;
          // The answer is only kept for debugging: a huge or endless body must not hold a worker.
          if (size >= SNIPPET_BYTES) {
            done();
            res.destroy();
          }
        });
        res.on('end', done);
        res.on('error', done);
      },
    );
    // One limit for the whole exchange. A socket timeout would restart with every byte received.
    const timer = setTimeout(() => {
      settle({ errorKind: 'timeout', errorMessage: `no answer in ${options.timeoutMs} ms` });
      req.destroy();
    }, options.timeoutMs);
    req.on('error', (error) => settle({ errorKind: kindOf(error), errorMessage: error.message }));
    req.end(body);
  });
}

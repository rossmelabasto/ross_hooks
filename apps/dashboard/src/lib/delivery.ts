import type { ErrorKind } from '@ross-hooks/core';
import type { Attempt, Delivery, DeliveryStatus, PublicEndpoint } from './types';

export const STATUS_LABEL: Record<DeliveryStatus, string> = {
  scheduled: 'Scheduled',
  in_flight: 'Sending',
  delivered: 'Delivered',
  dead: 'Failed',
};

const HTTP_REASONS: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  301: 'Moved Permanently',
  302: 'Found',
  307: 'Temporary Redirect',
  308: 'Permanent Redirect',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  408: 'Request Timeout',
  409: 'Conflict',
  410: 'Gone',
  413: 'Content Too Large',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Content',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

const ERROR_LABEL: Record<Exclude<ErrorKind, 'http_status'>, string> = {
  timeout: 'Timed out',
  dns: 'Host name not found',
  connection: 'Connection failed',
  tls: 'TLS certificate problem',
  blocked_address: 'Address not allowed',
  endpoint_inactive: 'Not sent',
  unknown: 'Unknown error',
};

export interface Outcome {
  statusCode?: number;
  errorKind?: ErrorKind;
  message?: string;
}

export const lastOutcome = (delivery: Delivery): Outcome => ({
  statusCode: delivery.lastStatusCode,
  errorKind: delivery.lastErrorKind,
  message: delivery.lastError,
});
export const attemptOutcome = (attempt: Attempt): Outcome => ({
  statusCode: attempt.statusCode,
  errorKind: attempt.errorKind,
  message: attempt.errorMessage,
});

/** `detail` is only set when the message adds something to the label. */
export function describeOutcome({ statusCode, errorKind, message }: Outcome) {
  if (statusCode !== undefined) {
    const reason = HTTP_REASONS[statusCode];
    return { label: `HTTP ${statusCode}${reason ? ` ${reason}` : ''}`, detail: undefined };
  }
  const label =
    errorKind && errorKind !== 'http_status' ? ERROR_LABEL[errorKind] : 'No result recorded';
  return { label, detail: message };
}

export function hostAndPath(url: string): string {
  if (!URL.canParse(url)) return url;
  const { host, pathname, search } = new URL(url);
  return host + (pathname === '/' ? '' : pathname) + search;
}

export const endpointName = (endpoint: PublicEndpoint) =>
  endpoint.description || hostAndPath(endpoint.url);

export interface TimelineStep {
  attempt: Attempt;
  /** Time since the previous attempt ended. */
  waitedMs?: number;
  /** The first attempt after somebody replayed the delivery. */
  replayed: boolean;
}

export function timeline(delivery: Delivery, attempts: readonly Attempt[]): TimelineStep[] {
  const own = attempts
    .filter((attempt) => attempt.endpointId === delivery.endpointId)
    .toSorted((a, b) => a.n - b.n);
  // Only the current cycle is known: the API does not record when a replay was asked for.
  const firstOfCycle = delivery.totalAttempts - delivery.attempts + 1;
  return own.map((attempt, i) => {
    const previous = own[i - 1];
    return {
      attempt,
      waitedMs: previous
        ? Math.max(
            0,
            Date.parse(attempt.startedAt) - Date.parse(previous.startedAt) - previous.durationMs,
          )
        : undefined,
      replayed: i > 0 && attempt.n === firstOfCycle,
    };
  });
}

import { describeOutcome, lastOutcome } from './delivery';
import { plural } from './format';
import { total } from './stats';
import type { Delivery, PublicEndpoint, StatsBucket } from './types';

export type EndpointState = 'healthy' | 'failing' | 'paused' | 'disabled';

export const STATE_LABEL: Record<EndpointState, string> = {
  healthy: 'Healthy',
  failing: 'Failing',
  paused: 'Paused',
  disabled: 'Disabled',
};

export function endpointState(endpoint: PublicEndpoint): EndpointState {
  if (endpoint.status !== 'active') return endpoint.status;
  return endpoint.consecutiveFailures > 0 ? 'failing' : 'healthy';
}

export interface EndpointSummary {
  endpoint: PublicEndpoint;
  state: EndpointState;
  /** Failed deliveries nobody has replayed. */
  waiting: number;
  lastFailure?: string;
}

const ORDER: EndpointState[] = ['disabled', 'failing', 'paused', 'healthy'];

export function summarize(
  endpoints: readonly PublicEndpoint[],
  dead: readonly Delivery[],
): EndpointSummary[] {
  const failed = Map.groupBy(dead, (item) => item.endpointId);
  return endpoints
    .map((endpoint) => {
      const own = failed.get(endpoint.id) ?? [];
      return {
        endpoint,
        state: endpointState(endpoint),
        waiting: own.length,
        lastFailure: own[0] && describeOutcome(lastOutcome(own[0])).label,
      };
    })
    .toSorted((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || b.waiting - a.waiting);
}

export type Tone = 'good' | 'warning' | 'bad' | 'neutral';
export interface Verdict {
  tone: Tone;
  title: string;
  detail: string;
}

const RETRYING_SHARE = 0.05;

export function verdict(
  endpoints: readonly PublicEndpoint[],
  buckets: readonly StatsBucket[],
  waiting: { count: number; more: boolean },
): Verdict {
  const states = endpoints.map(endpointState);
  const count = (state: EndpointState) => states.filter((s) => s === state).length;
  const broken = count('failing') + count('disabled');
  // Two buckets: the current hour alone is nearly empty just after it starts.
  const recent = total(buckets.slice(-2));
  const waitingText =
    waiting.count > 0
      ? `${waiting.more ? 'More than ' : ''}${plural(waiting.count, 'failed delivery', 'failed deliveries')} not replayed yet.`
      : '';

  if (broken > 0) {
    const parts = [
      count('disabled') > 0 &&
        (count('disabled') === 1
          ? '1 is disabled and gets no events.'
          : `${count('disabled')} are disabled and get no events.`),
      waitingText,
    ];
    return {
      tone: 'bad',
      title: `${broken} of ${plural(endpoints.length, 'endpoint')} ${broken === 1 ? 'needs' : 'need'} attention`,
      detail: parts.filter(Boolean).join(' '),
    };
  }
  if (endpoints.length > 0 && count('paused') === endpoints.length) {
    return {
      tone: 'neutral',
      title: 'Nothing is being delivered',
      detail: 'Every endpoint is paused. Events sent now will not reach them.',
    };
  }
  // A failing receiver can take hours to exhaust its retries. Until then only attempts show it.
  if (recent.failedAttempts > recent.attempts * RETRYING_SHARE) {
    return {
      tone: 'warning',
      title: 'Some deliveries are being retried',
      detail:
        `${recent.failedAttempts} of ${plural(recent.attempts, 'attempt')} failed in the last two hours, but no endpoint has run out of retries. ${waitingText}`.trim(),
    };
  }
  return {
    tone: waiting.count > 0 ? 'warning' : 'good',
    title: waiting.count > 0 ? 'Endpoints work, old failures remain' : 'All endpoints are healthy',
    detail:
      waitingText ||
      (recent.attempts > 0
        ? `${plural(recent.attempts, 'attempt')} in the last two hours, ${recent.failedAttempts === 0 ? 'none' : recent.failedAttempts} failed.`
        : 'No deliveries in the last two hours.'),
  };
}

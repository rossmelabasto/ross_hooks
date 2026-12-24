import Link from 'next/link';
import type { ReactNode } from 'react';
import { endpointName, hostAndPath } from '@/lib/delivery';
import { formatCount, plural } from '@/lib/format';
import { type EndpointState, type EndpointSummary, STATE_LABEL } from '@/lib/health';
import { StatusMark } from './ui';

const MARK = { healthy: 'good', failing: 'bad', disabled: 'bad', paused: 'paused' } as const;

export function StateLabel({ state }: { state: EndpointState }) {
  return (
    <span className="flex items-center gap-2 text-sm font-medium">
      <StatusMark mark={MARK[state]} />
      {STATE_LABEL[state]}
    </span>
  );
}

function situation({ endpoint, state, lastFailure }: EndpointSummary): string {
  if (state === 'disabled') return endpoint.disabledReason ?? 'Stopped after repeated failures';
  if (state === 'paused') return 'Gets no new events until you resume it';
  if (state === 'healthy') return lastFailure ? 'Working again since the last failure' : '';
  const row = `${plural(endpoint.consecutiveFailures, 'delivery', 'deliveries')} in a row ran out of retries`;
  return lastFailure ? `${row}. Last result: ${lastFailure}` : row;
}

export function EndpointList({
  summaries,
  moreDead,
  action,
}: {
  summaries: EndpointSummary[];
  /** There are more failures than the ones counted. */
  moreDead: boolean;
  action?: (summary: EndpointSummary) => ReactNode;
}) {
  return (
    <ul className="divide-y divide-line border-y border-line">
      {summaries.map((summary) => {
        const { endpoint, state, waiting } = summary;
        const detail = situation(summary);
        return (
          <li
            key={endpoint.id}
            className="grid items-center gap-x-6 gap-y-2 py-4 md:grid-cols-[6rem_minmax(0,1fr)_minmax(0,1fr)_11.5rem]"
          >
            <StateLabel state={state} />
            <div className="min-w-0">
              <Link href={`/endpoints/${endpoint.id}`} className="link wrap-anywhere font-medium">
                {endpointName(endpoint)}
              </Link>
              {endpoint.description && (
                <p className="truncate font-mono text-xs text-muted" title={endpoint.url}>
                  {hostAndPath(endpoint.url)}
                </p>
              )}
            </div>
            <div className="min-w-0 text-sm">
              {detail && <p className="wrap-anywhere">{detail}</p>}
              <p className="wrap-anywhere text-muted">
                Listens to{' '}
                {endpoint.eventTypes.includes('*') ? 'every event' : endpoint.eventTypes.join(', ')}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 md:justify-end">
              {waiting > 0 && (
                <Link href={`/failed?endpoint=${endpoint.id}`} className="link text-sm">
                  {formatCount(waiting)}
                  {moreDead && '+'} failed
                </Link>
              )}
              {action?.(summary)}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

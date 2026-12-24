'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { describeOutcome, endpointName, lastOutcome } from '@/lib/delivery';
import { capitalize, plural } from '@/lib/format';
import { useLive } from '@/lib/live';
import type { FailedView } from '@/lib/views';
import { Ago } from './clock';
import { Notice, type NoticeState } from './notice';
import { Pager } from './pager';
import { ReplayAll, ReplayButton } from './replay';
import { Empty, PageHeader } from './ui';

export function Failed({
  initial,
  endpointId,
  cursor,
}: {
  initial: FailedView;
  endpointId?: string;
  cursor?: string;
}) {
  const router = useRouter();
  const filter: Record<string, string> = endpointId ? { endpoint: endpointId } : {};
  const search = new URLSearchParams({ ...filter, ...(cursor ? { cursor } : {}) });
  const [data, refresh] = useLive(`failed?${search}`, initial);
  const [notice, setNotice] = useState<NoticeState>();
  const { items, endpoints } = data;
  const byId = new Map(endpoints.map((endpoint) => [endpoint.id, endpoint]));
  const chosen = endpointId ? byId.get(endpointId) : undefined;

  return (
    <>
      <PageHeader
        title="Failed deliveries"
        actions={
          items.length > 0 &&
          (!endpointId || chosen?.status === 'active') && (
            <ReplayAll
              endpointId={endpointId}
              target={chosen ? endpointName(chosen) : 'every endpoint'}
              label="Replay all"
              inactive={items.some((item) => byId.get(item.endpointId)?.status !== 'active')}
              onNotice={(next) => {
                setNotice(next);
                refresh();
              }}
            />
          )
        }
      >
        <p>
          These ran out of retries. Nothing is lost: fix the receiver, then replay them with a new
          set of retries.
        </p>
      </PageHeader>
      <Notice notice={notice} onClose={() => setNotice(undefined)} />

      {endpoints.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-3 text-sm">
          <label htmlFor="endpoint" className="text-muted">
            Endpoint
          </label>
          <select
            id="endpoint"
            value={endpointId ?? ''}
            onChange={(event) =>
              router.push(event.target.value ? `/failed?endpoint=${event.target.value}` : '/failed')
            }
            className="h-9 min-w-0 max-w-full rounded-ui border border-line bg-bg px-2 max-sm:h-11 max-sm:text-base"
          >
            <option value="">All endpoints</option>
            {endpoints.map((endpoint) => (
              <option key={endpoint.id} value={endpoint.id}>
                {endpointName(endpoint)}
              </option>
            ))}
          </select>
        </div>
      )}

      {items.length === 0 ? (
        <NothingFailed filtered={endpointId !== undefined} more={data.cursor !== undefined} />
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {items.map((item) => {
            const endpoint = byId.get(item.endpointId);
            const { label, detail } = describeOutcome(lastOutcome(item));
            const name = endpoint ? endpointName(endpoint) : 'Deleted endpoint';
            return (
              <li
                key={`${item.eventId}#${item.endpointId}`}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-2 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7rem_5.5rem]"
              >
                <div className="min-w-0">
                  <p className="wrap-anywhere font-medium">{label}</p>
                  <p className="wrap-anywhere text-sm text-muted">
                    {detail && `${capitalize(detail)} · `}
                    {plural(item.totalAttempts, 'attempt')}
                  </p>
                </div>
                <div className="min-w-0 max-md:order-last max-md:col-span-2">
                  <p>
                    <Link
                      href={`/events/${item.eventId}`}
                      className="link wrap-anywhere font-mono text-sm"
                    >
                      {item.eventType}
                    </Link>
                    <span className="text-sm text-muted md:hidden">
                      {' · '}
                      <Ago iso={item.updatedAt} />
                    </span>
                  </p>
                  <p className="wrap-anywhere text-sm text-muted">to {name}</p>
                </div>
                <Ago
                  iso={item.updatedAt}
                  className="text-right text-sm tabular-nums text-muted max-md:hidden"
                />
                <div className="flex justify-end">
                  {endpoint?.status === 'active' ? (
                    <ReplayButton
                      eventId={item.eventId}
                      endpointId={item.endpointId}
                      name={`${item.eventType} to ${name}`}
                      onDone={() => {
                        setNotice({
                          tone: 'good',
                          text: (
                            <>
                              Sending again.{' '}
                              <Link href={`/events/${item.eventId}`} className="link">
                                Follow it in the event
                              </Link>
                            </>
                          ),
                        });
                        refresh();
                      }}
                      onError={(text) => setNotice({ tone: 'bad', text })}
                    />
                  ) : (
                    <span className="text-right text-sm text-muted">
                      {endpoint ? (
                        <Link href={`/endpoints/${endpoint.id}`} className="link">
                          Endpoint {endpoint.status}
                        </Link>
                      ) : (
                        'Cannot replay'
                      )}
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <Pager path="/failed" params={filter} cursor={data.cursor} isFirst={!cursor} />
    </>
  );
}

function NothingFailed({ filtered, more }: { filtered: boolean; more: boolean }) {
  if (filtered && more) {
    return (
      <Empty title="None among the newest 500 failures">
        This endpoint may have older ones. Use Older to keep looking.
      </Empty>
    );
  }
  return (
    <Empty title={filtered ? 'Nothing failed for this endpoint' : 'Nothing has failed'}>
      Deliveries appear here when their last retry fails.
    </Empty>
  );
}

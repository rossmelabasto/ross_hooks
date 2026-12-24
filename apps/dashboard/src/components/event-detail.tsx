'use client';

import Link from 'next/link';
import { useState } from 'react';
import { endpointName, hostAndPath } from '@/lib/delivery';
import { useLive } from '@/lib/live';
import type { Delivery, PublicEndpoint } from '@/lib/types';
import type { EventView } from '@/lib/views';
import { Clock } from './clock';
import { CodeBlock, CopyButton } from './copy';
import { DeliveryStatusLabel, DeliveryTimeline, DiagnosisNote } from './delivery-timeline';
import { Notice, type NoticeState } from './notice';
import { ReplayButton } from './replay';
import { Empty, PageHeader, SectionTitle, Tag } from './ui';

const ORDER = ['dead', 'in_flight', 'scheduled', 'delivered'];

export function EventDetail({ initial }: { initial: EventView }) {
  const [data, refresh] = useLive(`events/${initial.event.id}`, initial);
  const [notice, setNotice] = useState<NoticeState>();
  const { event, attempts, diagnoses, endpoints } = data;
  // Ordered once, so a delivery does not jump while someone reads it.
  const [rank] = useState(
    () => new Map(initial.deliveries.map((item) => [item.endpointId, ORDER.indexOf(item.status)])),
  );
  const deliveries = data.deliveries.toSorted(
    (a, b) => (rank.get(a.endpointId) ?? 9) - (rank.get(b.endpointId) ?? 9),
  );
  const canReceive = ({ id, status }: PublicEndpoint) =>
    status === 'active' || event.targetEndpointId === id;
  const body = JSON.stringify(
    { id: event.id, type: event.type, timestamp: event.createdAt, data: event.data },
    null,
    2,
  );

  return (
    <>
      <p className="mb-3 text-sm">
        <Link href="/events" className="link text-muted hover:text-fg">
          All events
        </Link>
      </p>
      <PageHeader title={event.type}>
        <dl className="flex flex-wrap items-baseline gap-x-6 gap-y-1 text-sm">
          <div className="flex min-w-0 items-baseline">
            <dt className="sr-only">Event id</dt>
            <dd className="wrap-anywhere min-w-0 font-mono">{event.id}</dd>
            <CopyButton text={event.id} label="the event id" />
          </div>
          <div className="flex gap-2">
            <dt>Received</dt>
            <dd className="text-fg">
              <Clock iso={event.createdAt} date />
            </dd>
          </div>
          {event.idempotencyKey && (
            <div className="flex min-w-0 gap-2">
              <dt className="whitespace-nowrap">Idempotency key</dt>
              <dd className="wrap-anywhere min-w-0 font-mono text-fg">{event.idempotencyKey}</dd>
            </div>
          )}
          {event.targetEndpointId && (
            <div>
              <dt className="sr-only">Kind</dt>
              <dd>
                <Tag>Test event</Tag>
              </dd>
            </div>
          )}
        </dl>
      </PageHeader>
      <Notice notice={notice} onClose={() => setNotice(undefined)} />

      <div className="grid gap-x-14 gap-y-12 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section aria-labelledby="deliveries" className="min-w-0">
          <SectionTitle id="deliveries">Deliveries</SectionTitle>
          {deliveries.length === 0 ? (
            <div className="mt-3">
              {event.endpointCount === 0 ? (
                <Empty title="No endpoint matched this event">
                  No active endpoint listened to{' '}
                  <code className="font-mono text-sm">{event.type}</code> when it arrived. Endpoints
                  added later do not get past events, so send it again if you need it.
                </Empty>
              ) : (
                <Empty title="Looking for endpoints">
                  The event is stored. Its deliveries appear here in a moment.
                </Empty>
              )}
            </div>
          ) : (
            <ul className="mt-3 divide-y divide-line border-t border-line">
              {deliveries.map((delivery) => {
                const endpoint = endpoints.find(({ id }) => id === delivery.endpointId);
                const diagnosis = diagnoses.find(
                  ({ endpointId }) => endpointId === delivery.endpointId,
                );
                const name = endpoint ? endpointName(endpoint) : 'Deleted endpoint';
                return (
                  <li key={delivery.endpointId} className="py-6">
                    <div className="mb-5 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
                      <div className="min-w-0">
                        <h3 className="wrap-anywhere text-base font-medium">
                          {endpoint ? (
                            <Link href={`/endpoints/${endpoint.id}`} className="link">
                              {name}
                            </Link>
                          ) : (
                            name
                          )}
                        </h3>
                        <p className="wrap-anywhere font-mono text-xs text-muted">
                          {endpoint
                            ? endpoint.description && hostAndPath(endpoint.url)
                            : delivery.endpointId}
                        </p>
                      </div>
                      <div className="flex items-center gap-4">
                        <DeliveryStatusLabel delivery={delivery} />
                        {endpoint && finished(delivery) && !canReceive(endpoint) && (
                          <span className="text-sm text-muted">Endpoint {endpoint.status}</span>
                        )}
                        {endpoint && finished(delivery) && canReceive(endpoint) && (
                          <ReplayButton
                            eventId={event.id}
                            endpointId={endpoint.id}
                            name={`to ${name}`}
                            onDone={() => {
                              setNotice({ tone: 'good', text: `Sending to ${name} again.` });
                              refresh();
                            }}
                            onError={(text) => setNotice({ tone: 'bad', text })}
                          />
                        )}
                      </div>
                    </div>
                    {diagnosis && <DiagnosisNote diagnosis={diagnosis} />}
                    <DeliveryTimeline delivery={delivery} attempts={attempts} />
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section aria-labelledby="payload" className="min-w-0 lg:sticky lg:top-20 lg:self-start">
          <SectionTitle id="payload">Payload</SectionTitle>
          <div className="mt-3">
            <CodeBlock
              title="Body, formatted for reading"
              label="the payload"
              text={body}
              className="max-h-[calc(100dvh-14rem)]"
            />
          </div>
          <p className="mt-3 text-sm text-muted">
            Receivers get the same JSON without spaces. The signature covers those exact bytes.
          </p>
        </section>
      </div>
    </>
  );
}

const finished = ({ status }: Delivery) => status === 'dead' || status === 'delivered';

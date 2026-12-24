'use client';

import Link from 'next/link';
import { useState } from 'react';
import { formatCount, formatRate } from '@/lib/format';
import { summarize, type Tone, verdict } from '@/lib/health';
import { useLive } from '@/lib/live';
import { columns, total } from '@/lib/stats';
import type { OverviewView, Range } from '@/lib/views';
import { AttemptsChart } from './attempts-chart';
import { EndpointList } from './endpoint-list';
import { EventList } from './event-list';
import { FirstSteps, SendEventExample } from './first-steps';
import { Latency } from './latency';
import { Notice, type NoticeState } from './notice';
import { ReplayAll } from './replay';
import { buttonClass, SectionTitle, StatusMark } from './ui';

const RANGE: Record<Range, { label: string; column: number }> = {
  24: { label: '24 hours', column: 1 },
  72: { label: '3 days', column: 3 },
  168: { label: '7 days', column: 6 },
};
const MARK = {
  good: 'good',
  warning: 'warning',
  bad: 'bad',
  neutral: 'paused',
} as const satisfies Record<Tone, string>;
const SHOWN_ENDPOINTS = 6;

export function Overview({
  initial,
  range,
  apiUrl,
}: {
  initial: OverviewView;
  range: Range;
  apiUrl: string;
}) {
  const [data, refresh] = useLive(`overview?hours=${range}`, initial);
  const [notice, setNotice] = useState<NoticeState>();
  const { buckets, endpoints, dead, moreDead, events } = data;
  if (endpoints.length === 0 && events.length === 0) return <FirstSteps apiUrl={apiUrl} />;

  const status = verdict(endpoints, buckets, { count: dead.length, more: moreDead });
  const summaries = summarize(endpoints, dead);
  const sum = total(buckets);
  const finished = sum.delivered + sum.dead;

  return (
    <>
      <Notice notice={notice} onClose={() => setNotice(undefined)} />
      <div className="flex items-start gap-4 sm:gap-5">
        <StatusMark mark={MARK[status.tone]} className="mt-1.5 size-7 sm:mt-2 sm:size-9" />
        <div className="min-w-0">
          <h1 className="text-balance font-display text-3xl font-semibold leading-tight sm:text-5xl sm:leading-[1.1]">
            {status.title}
          </h1>
          <p className="mt-3 max-w-[68ch] text-muted">{status.detail}</p>
        </div>
      </div>

      <section aria-labelledby="endpoints" className="mt-10">
        <div className="mb-3 flex items-baseline justify-between">
          <SectionTitle id="endpoints">Endpoints</SectionTitle>
          {endpoints.length > SHOWN_ENDPOINTS && (
            <Link href="/endpoints" className="link text-sm">
              See all {formatCount(endpoints.length)}
            </Link>
          )}
        </div>
        {endpoints.length === 0 ? (
          <p className="border-y border-line py-6">
            There are no endpoints, so events reach nobody.{' '}
            <Link href="/endpoints/new" className="link">
              Create one
            </Link>
          </p>
        ) : (
          <EndpointList
            summaries={summaries.slice(0, SHOWN_ENDPOINTS)}
            moreDead={moreDead}
            action={({ endpoint, waiting, state }) => {
              if (state === 'disabled') {
                return (
                  <Link href={`/endpoints/${endpoint.id}`} className={buttonClass()}>
                    Review
                  </Link>
                );
              }
              if (waiting === 0 || state === 'paused') return null;
              return (
                <ReplayAll
                  endpointId={endpoint.id}
                  target={endpoint.description || 'this endpoint'}
                  label="Replay all"
                  onNotice={(next) => {
                    setNotice(next);
                    refresh();
                  }}
                />
              );
            }}
          />
        )}
      </section>

      <section aria-labelledby="traffic" className="mt-14">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SectionTitle id="traffic">Traffic</SectionTitle>
          <nav aria-label="Period" className="flex rounded-ui border border-line text-sm">
            {(Object.keys(RANGE) as `${Range}`[]).map((hours) => (
              <Link
                key={hours}
                href={hours === '24' ? '/' : `/?hours=${hours}`}
                scroll={false}
                aria-current={Number(hours) === range ? 'true' : undefined}
                className={`flex min-h-9 items-center px-3 ${
                  Number(hours) === range ? 'bg-bg-3' : 'text-muted hover:text-fg'
                }`}
              >
                {RANGE[Number(hours) as Range].label}
              </Link>
            ))}
          </nav>
        </div>

        <dl className="mt-6 grid grid-cols-2 gap-x-8 gap-y-5 sm:flex sm:flex-wrap sm:gap-x-14">
          <Figure name="Events received" value={formatCount(sum.events)} />
          <Figure
            name="Deliveries that arrived"
            value={formatRate(sum.delivered, finished)}
            detail={finished > 0 ? `${formatCount(sum.delivered)} of ${formatCount(finished)}` : ''}
          />
          <Figure
            name="Attempts accepted"
            value={formatRate(sum.attempts - sum.failedAttempts, sum.attempts)}
            detail={
              sum.attempts > 0
                ? `${formatCount(sum.attempts - sum.failedAttempts)} of ${formatCount(sum.attempts)}`
                : ''
            }
          />
        </dl>

        {sum.attempts === 0 ? (
          <p className="mt-6 border-y border-line py-10 text-muted">
            No delivery attempts in the last {RANGE[range].label}.
          </p>
        ) : (
          <div className="mt-8 grid gap-x-14 gap-y-12 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <div>
              <h3 className="mb-3 font-medium">Attempts per {perLabel(RANGE[range].column)}</h3>
              <AttemptsChart data={columns(buckets, RANGE[range].column)} />
            </div>
            <div>
              <h3 className="mb-3 font-medium">Time to answer</h3>
              <Latency counts={sum.latency} />
            </div>
          </div>
        )}
      </section>

      <section aria-labelledby="latest" className="mt-14">
        <div className="mb-3 flex items-baseline justify-between">
          <SectionTitle id="latest">Latest events</SectionTitle>
          {events.length > 0 && (
            <Link href="/events" className="link text-sm">
              See all
            </Link>
          )}
        </div>
        {events.length > 0 ? <EventList events={events} /> : <SendEventExample apiUrl={apiUrl} />}
      </section>
    </>
  );
}

const perLabel = (hours: number) => (hours === 1 ? 'hour' : `${hours} hours`);

function Figure({ name, value, detail }: { name: string; value: string; detail?: string }) {
  return (
    <div>
      <dt className="text-sm text-muted">{name}</dt>
      <dd>
        <span className="font-display text-2xl font-semibold">{value}</span>
        {detail && <span className="ml-2 text-sm text-muted">{detail}</span>}
      </dd>
    </div>
  );
}

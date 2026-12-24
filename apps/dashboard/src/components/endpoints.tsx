'use client';

import Link from 'next/link';
import { plural } from '@/lib/format';
import { summarize } from '@/lib/health';
import { useLive } from '@/lib/live';
import type { EndpointsView } from '@/lib/views';
import { useDemo } from './demo';
import { EndpointList } from './endpoint-list';
import { buttonClass, Empty, PageHeader } from './ui';

export function Endpoints({ initial }: { initial: EndpointsView }) {
  const [{ endpoints, dead, moreDead }] = useLive('endpoints', initial);
  const demo = useDemo();
  return (
    <>
      <PageHeader
        title="Endpoints"
        actions={
          !demo && (
            <Link href="/endpoints/new" className={buttonClass('primary')}>
              Create endpoint
            </Link>
          )
        }
      >
        <p>The URLs that receive your events. The ones with problems come first.</p>
      </PageHeader>
      {endpoints.length === 0 ? (
        <Empty title="No endpoints yet">
          Create one to start receiving events. Until then, events are stored but sent to nobody.
        </Empty>
      ) : (
        <>
          <EndpointList summaries={summarize(endpoints, dead)} moreDead={moreDead} />
          <p className="mt-4 text-sm text-muted">{plural(endpoints.length, 'endpoint')} of 50.</p>
        </>
      )}
    </>
  );
}

'use client';

import { useLive } from '@/lib/live';
import type { EventsView } from '@/lib/views';
import { EventList } from './event-list';
import { SendEventExample } from './first-steps';
import { Pager } from './pager';
import { Empty, PageHeader } from './ui';

export function Events({
  initial,
  cursor,
  apiUrl,
}: {
  initial: EventsView;
  cursor?: string;
  apiUrl: string;
}) {
  const search = cursor ? `?${new URLSearchParams({ cursor })}` : '';
  const [data] = useLive(`events${search}`, initial);
  return (
    <>
      <PageHeader title="Events">
        <p>
          Everything your app sent, newest first. Open one to see each delivery and its attempts.
        </p>
      </PageHeader>
      {data.items.length > 0 ? (
        <EventList events={data.items} />
      ) : cursor ? (
        <Empty title="No older events" />
      ) : (
        <div className="max-w-3xl">
          <Empty title="No events yet">
            Put your API key in <code className="font-mono text-sm">ROSS_HOOKS_KEY</code> and send
            the first one. It appears here by itself.
          </Empty>
          <div className="mt-6">
            <SendEventExample apiUrl={apiUrl} />
          </div>
        </div>
      )}
      <Pager path="/events" cursor={data.cursor} isFirst={!cursor} />
    </>
  );
}

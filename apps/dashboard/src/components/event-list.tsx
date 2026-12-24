import Link from 'next/link';
import { plural } from '@/lib/format';
import type { EventRow } from '@/lib/types';
import { Ago } from './clock';
import { StatusMark, Tag } from './ui';

function result({ endpointCount, failedCount }: EventRow) {
  if (endpointCount === undefined) return { mark: 'waiting', text: 'Being queued' } as const;
  if (endpointCount === 0) return { mark: 'none', text: 'No endpoint matched' } as const;
  if (failedCount) {
    const text = endpointCount === 1 ? 'Failed' : `${failedCount} of ${endpointCount} failed`;
    return { mark: 'bad', text } as const;
  }
  return { text: `For ${plural(endpointCount, 'endpoint')}` } as const;
}

export function EventList({ events }: { events: EventRow[] }) {
  return (
    <ul className="divide-y divide-line border-y border-line">
      {events.map((event) => {
        const { mark, text } = { mark: undefined, ...result(event) };
        return (
          <li
            key={event.id}
            className="relative isolate grid grid-cols-[1fr_auto] items-baseline gap-x-6 gap-y-0.5 py-3 before:absolute before:inset-0 before:-z-10 hover:before:bg-bg-2 sm:before:-inset-x-3 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_10rem_6rem]"
          >
            <span className="flex min-w-0 items-baseline gap-2">
              {/* The link covers the row, so all of it can be clicked. */}
              <Link
                href={`/events/${event.id}`}
                className="truncate font-mono text-sm font-medium after:absolute after:inset-0"
              >
                {event.type}
              </Link>
              {event.isTest && <Tag>Test</Tag>}
            </span>
            <code className="truncate font-mono text-xs text-muted max-md:hidden">
              {event.preview}
            </code>
            <span className="flex items-center gap-2 text-sm max-md:order-last max-md:col-span-2">
              {mark && <StatusMark mark={mark} className="size-3" />}
              <span className={mark === 'bad' ? '' : 'text-muted'}>{text}</span>
            </span>
            <Ago iso={event.createdAt} className="text-right text-sm tabular-nums text-muted" />
          </li>
        );
      })}
    </ul>
  );
}

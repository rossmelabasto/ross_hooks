import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ApiDown } from '@/components/api-down';
import { EventDetail } from '@/components/event-detail';
import { load } from '@/lib/load';
import { EVENT_ID, loadEvent } from '@/lib/views';

export const metadata: Metadata = { title: 'Event' };

export default async function EventPage({ params }: PageProps<'/events/[id]'>) {
  const { id } = await params;
  if (!EVENT_ID.test(id)) notFound();
  const data = await load((api) => loadEvent(api, id));
  if (!data) return <ApiDown />;
  return <EventDetail key={id} initial={data} />;
}

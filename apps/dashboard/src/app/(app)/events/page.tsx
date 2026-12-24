import type { Metadata } from 'next';
import { ApiDown } from '@/components/api-down';
import { Events } from '@/components/events';
import { apiUrl } from '@/lib/api';
import { load } from '@/lib/load';
import { cursorParam, loadEvents } from '@/lib/views';

export const metadata: Metadata = { title: 'Events' };

export default async function EventsPage({ searchParams }: PageProps<'/events'>) {
  const cursor = cursorParam(await searchParams);
  const data = await load((api) => loadEvents(api, cursor));
  if (!data) return <ApiDown />;
  return <Events initial={data} cursor={cursor} apiUrl={apiUrl()} />;
}

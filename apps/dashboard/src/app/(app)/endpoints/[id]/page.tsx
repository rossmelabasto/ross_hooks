import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ApiDown } from '@/components/api-down';
import { EndpointDetail } from '@/components/endpoint-detail';
import { load } from '@/lib/load';
import { ENDPOINT_ID, loadEndpoint } from '@/lib/views';

export const metadata: Metadata = { title: 'Endpoint' };

export default async function EndpointPage({ params }: PageProps<'/endpoints/[id]'>) {
  const { id } = await params;
  if (!ENDPOINT_ID.test(id)) notFound();
  const data = await load((api) => loadEndpoint(api, id));
  if (!data) return <ApiDown />;
  return <EndpointDetail key={id} initial={data} />;
}

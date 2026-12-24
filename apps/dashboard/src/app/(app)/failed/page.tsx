import type { Metadata } from 'next';
import { ApiDown } from '@/components/api-down';
import { Failed } from '@/components/failed';
import { load } from '@/lib/load';
import { cursorParam, endpointParam, loadFailed } from '@/lib/views';

export const metadata: Metadata = { title: 'Failed deliveries' };

export default async function FailedPage({ searchParams }: PageProps<'/failed'>) {
  const params = await searchParams;
  const cursor = cursorParam(params);
  const endpointId = endpointParam(params);
  const data = await load((api) => loadFailed(api, endpointId, cursor));
  if (!data) return <ApiDown />;
  return <Failed initial={data} endpointId={endpointId} cursor={cursor} />;
}

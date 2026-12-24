import type { Metadata } from 'next';
import { ApiDown } from '@/components/api-down';
import { Endpoints } from '@/components/endpoints';
import { load } from '@/lib/load';
import { loadEndpoints } from '@/lib/views';

export const metadata: Metadata = { title: 'Endpoints' };

export default async function EndpointsPage() {
  const data = await load(loadEndpoints);
  if (!data) return <ApiDown />;
  return <Endpoints initial={data} />;
}

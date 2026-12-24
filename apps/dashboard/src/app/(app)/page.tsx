import type { Metadata } from 'next';
import { ApiDown } from '@/components/api-down';
import { Overview } from '@/components/overview';
import { apiUrl } from '@/lib/api';
import { load } from '@/lib/load';
import { loadOverview, rangeParam } from '@/lib/views';

export const metadata: Metadata = { title: 'Overview' };

export default async function OverviewPage({ searchParams }: PageProps<'/'>) {
  const range = rangeParam(await searchParams);
  const data = await load((api) => loadOverview(api, range));
  if (!data) return <ApiDown />;
  return <Overview initial={data} range={range} apiUrl={apiUrl()} />;
}

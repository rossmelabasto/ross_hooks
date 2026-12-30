import type { Metadata } from 'next';
import { ApiDown } from '@/components/api-down';
import { Jobs } from '@/components/jobs';
import { apiUrl } from '@/lib/api';
import { load } from '@/lib/load';
import { loadJobs } from '@/lib/views';

export const metadata: Metadata = { title: 'Jobs' };

export default async function JobsPage() {
  const data = await load(loadJobs);
  if (!data) return <ApiDown />;
  return <Jobs initial={data} apiUrl={apiUrl()} />;
}

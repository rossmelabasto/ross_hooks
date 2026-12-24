import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { NewEndpoint } from '@/components/new-endpoint';
import { requireSession } from '@/lib/session';

export const metadata: Metadata = { title: 'New endpoint' };

export default async function NewEndpointPage() {
  if ((await requireSession()).demo) redirect('/endpoints');
  return <NewEndpoint />;
}

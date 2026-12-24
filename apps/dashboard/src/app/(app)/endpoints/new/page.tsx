import type { Metadata } from 'next';
import { NewEndpoint } from '@/components/new-endpoint';

export const metadata: Metadata = { title: 'New endpoint' };

export default function NewEndpointPage() {
  return <NewEndpoint />;
}

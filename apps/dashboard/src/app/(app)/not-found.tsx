import Link from 'next/link';
import { PageHeader } from '@/components/ui';

export default function NotFound() {
  return (
    <PageHeader title="Not found">
      <p>
        This event or endpoint does not exist in the app you are signed in to. It may have been
        deleted, or it expired. Go to{' '}
        <Link href="/events" className="link text-fg">
          events
        </Link>{' '}
        or{' '}
        <Link href="/endpoints" className="link text-fg">
          endpoints
        </Link>
        .
      </p>
    </PageHeader>
  );
}

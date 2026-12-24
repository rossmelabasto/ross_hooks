'use client';

import { Button, PageHeader } from '@/components/ui';

export default function ErrorPage({ retry }: { error: unknown; retry: () => void }) {
  return (
    <PageHeader
      title="This page could not be shown"
      actions={<Button onClick={retry}>Try again</Button>}
    >
      <p>Something failed in the dashboard itself. Deliveries are not affected.</p>
    </PageHeader>
  );
}

'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useTransition } from 'react';
import { setDown } from '@/lib/live';
import { Button, PageHeader } from './ui';

export function ApiDown() {
  const router = useRouter();
  const [pending, start] = useTransition();
  useEffect(() => {
    setDown(true);
    const timer = setInterval(() => {
      if (!document.hidden) router.refresh();
    }, 5000);
    return () => {
      setDown(false);
      clearInterval(timer);
    };
  }, [router]);

  return (
    <PageHeader
      title="The API is not answering"
      actions={
        <Button busy={pending} onClick={() => start(() => router.refresh())}>
          Try now
        </Button>
      }
    >
      <p>
        This only affects the dashboard’s view: accepted events are stored and keep their retries.
        The page comes back by itself when the API answers. If it does not, check that it is running
        and that <code className="font-mono text-sm">HOOKS_API_URL</code> points to it.
      </p>
    </PageHeader>
  );
}

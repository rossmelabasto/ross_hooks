'use client';

import Link from 'next/link';
import { createContext, type ReactNode, useContext } from 'react';

const DemoContext = createContext(false);

export const useDemo = () => useContext(DemoContext);

export function DemoProvider({ demo, children }: { demo: boolean; children: ReactNode }) {
  return <DemoContext value={demo}>{children}</DemoContext>;
}

export function DemoBanner() {
  if (!useDemo()) return null;
  return (
    <p className="border-b border-line bg-bg-2 px-4 py-2 text-center text-sm">
      Public demo: sample events, sent and retried for real. You can look at everything but change
      nothing.{' '}
      <a href="https://github.com/rossmelabasto/ross_hooks" className="link whitespace-nowrap">
        Read the code
      </a>
    </p>
  );
}

export function DemoLimits() {
  return (
    <p className="mt-10 max-w-[65ch] text-muted">
      With your own installation, this page also lets you pause the endpoint, send it a test event,
      see and rotate its signing secret, and edit or delete it.{' '}
      <Link href="/events" className="link">
        See what was sent
      </Link>
    </p>
  );
}

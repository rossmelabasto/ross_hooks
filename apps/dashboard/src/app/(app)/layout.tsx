import type { App } from '@ross-hooks/core';
import type { ReactNode } from 'react';
import { DemoBanner, DemoProvider } from '@/components/demo';
import { ConnectionBanner, Header } from '@/components/header';
import { readPreferences } from '@/lib/preferences';
import { apiFor, requireSession } from '@/lib/session';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const [session, { theme }] = await Promise.all([requireSession(), readPreferences()]);
  // Pages report API problems. Here it only means there is no name to show.
  const me = await apiFor(session)<{ app: App }>('GET', '/v1/me').catch(() => undefined);
  return (
    <DemoProvider demo={session.demo}>
      <a
        href="#content"
        className="absolute left-4 top-2 z-20 -translate-y-20 rounded-ui bg-accent px-3 py-2 text-accent-ink focus:translate-y-0"
      >
        Skip to content
      </a>
      <Header appName={me?.app.name} theme={theme} />
      <DemoBanner />
      <ConnectionBanner />
      <main
        id="content"
        tabIndex={-1}
        className="mx-auto max-w-7xl px-4 pb-20 pt-8 sm:px-6 sm:pt-10"
      >
        {children}
      </main>
    </DemoProvider>
  );
}

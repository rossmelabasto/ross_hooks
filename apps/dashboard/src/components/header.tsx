'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { signOut } from '@/lib/actions';
import { setPaused, useLiveState } from '@/lib/live';
import { Clock } from './clock';
import { useDemo } from './demo';
import { Button, buttonClass, StatusMark } from './ui';

const SECTIONS = [
  ['/', 'Overview'],
  ['/events', 'Events'],
  ['/failed', 'Failed'],
  ['/endpoints', 'Endpoints'],
  ['/jobs', 'Jobs'],
] as const;

export function Wordmark() {
  return (
    <span className="font-display text-xl font-semibold tracking-tight">
      ross<span className="text-accent">_</span>hooks
    </span>
  );
}

export function Header({ appName, theme }: { appName?: string; theme: Theme }) {
  const pathname = usePathname();
  return (
    <header className="sticky top-0 z-10 border-b border-line bg-bg">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-8 px-4 sm:px-6">
        <Link href="/" className="py-3" aria-label="ross_hooks, overview">
          <Wordmark />
        </Link>
        <nav
          aria-label="Sections"
          className="flex gap-3 max-sm:order-last max-sm:w-full max-sm:justify-between sm:gap-6"
        >
          {SECTIONS.map(([href, label]) => {
            const current = href === '/' ? pathname === '/' : pathname.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                aria-current={current ? 'page' : undefined}
                className={`border-b-2 pb-2.5 pt-3 text-[0.9375rem] ${
                  current ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg'
                }`}
              >
                {label}
              </Link>
            );
          })}
        </nav>
        <div className="ml-auto flex items-center gap-1">
          <LiveControl />
          <Menu appName={appName} theme={theme} />
        </div>
      </div>
    </header>
  );
}

function LiveControl() {
  const { paused, failingSince, down } = useLiveState();
  const retrying = down || failingSince !== undefined;
  const label = paused ? 'Paused' : retrying ? 'Retrying' : 'Live';
  return (
    <button
      type="button"
      aria-pressed={paused}
      aria-label={`Pause live updates. Now: ${label.toLowerCase()}`}
      title={paused ? 'Resume live updates' : 'Pause live updates'}
      onClick={() => setPaused(!paused)}
      className="flex min-h-9 items-center gap-2 rounded-ui px-2.5 text-sm hover:bg-bg-2"
    >
      {paused || retrying ? (
        <StatusMark mark={paused ? 'paused' : 'warning'} className="size-3" />
      ) : (
        <span className="pulse size-2 rounded-full bg-success" />
      )}
      {label}
    </button>
  );
}

export function ConnectionBanner() {
  const { failingSince, paused } = useLiveState();
  return (
    <div role="status">
      {failingSince && !paused && (
        <p className="border-b border-line bg-bg-2 px-4 py-2 text-center text-sm">
          The API is not answering. This page shows data from{' '}
          <Clock iso={new Date(failingSince).toISOString()} /> and keeps retrying.
        </p>
      )}
    </div>
  );
}

export type Theme = 'system' | 'light' | 'dark';
export const THEME_COOKIE = 'theme';

function applyTheme(theme: Theme) {
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  const age = theme === 'system' ? 0 : 31536000;
  // biome-ignore lint/suspicious/noDocumentCookie: Cookie Store API is not in every browser yet.
  document.cookie = `${THEME_COOKIE}=${theme}; path=/; max-age=${age}; samesite=lax`;
}

function Menu({ appName, theme: initial }: { appName?: string; theme: Theme }) {
  const details = useRef<HTMLDetailsElement>(null);
  const [theme, setTheme] = useState(initial);
  const demo = useDemo();

  useEffect(() => {
    const close = (event: Event) => {
      const menu = details.current;
      if (!menu?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== 'Escape') return;
        menu.open = false;
        menu.querySelector('summary')?.focus();
      } else if (!menu.contains(event.target as Node)) menu.open = false;
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, []);

  return (
    <details ref={details} className="relative">
      <summary className="flex min-h-9 list-none items-center rounded-ui px-2.5 text-sm hover:bg-bg-2">
        Menu
      </summary>
      <div className="absolute right-0 top-full mt-1 w-64 rounded-ui border border-line bg-bg p-4">
        <p className="text-sm text-muted">{demo ? 'Looking at' : 'Signed in to'}</p>
        <p className="wrap-anywhere font-medium">{appName ?? 'Unknown app'}</p>
        <fieldset className="mt-4 border-t border-line pt-4">
          <legend className="sr-only">Theme</legend>
          <p aria-hidden="true" className="text-sm text-muted">
            Theme
          </p>
          <div className="mt-2 flex justify-between">
            {(['system', 'light', 'dark'] as const).map((option) => (
              <label
                key={option}
                className="flex min-h-8 cursor-pointer items-center gap-2 text-sm"
              >
                <input
                  type="radio"
                  name="theme"
                  checked={theme === option}
                  onChange={() => {
                    setTheme(option);
                    applyTheme(option);
                  }}
                  className="accent-accent"
                />
                <span className="capitalize">{option}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {demo ? (
          <div className="mt-4 border-t border-line pt-4">
            <Link href="/sign-in" className={`${buttonClass()} w-full`}>
              Sign in with a key
            </Link>
          </div>
        ) : (
          <form action={signOut} className="mt-4 border-t border-line pt-4">
            <Button type="submit" className="w-full">
              Sign out
            </Button>
          </form>
        )}
      </div>
    </details>
  );
}

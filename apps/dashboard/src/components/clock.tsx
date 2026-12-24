'use client';

import { createContext, type ReactNode, useContext, useEffect, useSyncExternalStore } from 'react';
import { formatAgo, formatClock, formatDateTime, formatDuration } from '@/lib/format';

/** The server's time and zone, so the first client render matches the HTML. */
const ServerClock = createContext({ now: 0, timeZone: 'UTC' });

export const TIME_ZONE_COOKIE = 'tz';

let now = Date.now();
let timer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  timer ??= setInterval(() => {
    now = Date.now();
    for (const notify of listeners) notify();
  }, 1000);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}
const subscribeToNothing = () => () => {};
const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function ClockProvider({
  serverNow,
  timeZone,
  children,
}: {
  serverNow: number;
  timeZone: string;
  children: ReactNode;
}) {
  useEffect(() => {
    // biome-ignore lint/suspicious/noDocumentCookie: Cookie Store API is not in every browser yet.
    document.cookie = `${TIME_ZONE_COOKIE}=${localZone()}; path=/; max-age=31536000; samesite=lax`;
  }, []);
  return <ServerClock value={{ now: serverNow, timeZone }}>{children}</ServerClock>;
}

export function useNow() {
  const server = useContext(ServerClock);
  return useSyncExternalStore(
    subscribe,
    () => now,
    () => server.now,
  );
}

export function useTimeZone() {
  const server = useContext(ServerClock);
  return useSyncExternalStore(subscribeToNothing, localZone, () => server.timeZone);
}

export function Ago({ iso, className }: { iso: string; className?: string }) {
  const timeZone = useTimeZone();
  return (
    <time dateTime={iso} title={formatDateTime(iso, timeZone)} className={className}>
      {formatAgo(iso, useNow())}
    </time>
  );
}

export function Clock({ iso, date = false }: { iso: string; date?: boolean }) {
  const timeZone = useTimeZone();
  return (
    <time dateTime={iso} title={formatDateTime(iso, timeZone)}>
      {(date ? formatDateTime : formatClock)(iso, timeZone)}
    </time>
  );
}

export function Countdown({ iso }: { iso: string }) {
  const left = Date.parse(iso) - useNow();
  return (
    <>{left > 1000 ? `in ${formatDuration(Math.ceil(left / 1000) * 1000)}` : 'any moment now'}</>
  );
}

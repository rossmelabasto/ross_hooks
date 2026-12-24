'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';

/** Shared by every poller and by the control in the header. */
interface LiveState {
  paused: boolean;
  /** The page itself could not be loaded. */
  down: boolean;
  /** When the data stopped being fresh, or undefined while requests work. */
  failingSince?: number;
}

const INTERVAL_MS = 2000;
const RETRY_MS = 5000;
const INITIAL: LiveState = { paused: false, down: false };

let state = INITIAL;
const listeners = new Set<() => void>();

function update(next: Partial<LiveState>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const setPaused = (paused: boolean) => update({ paused });
export const setDown = (down: boolean) => update({ down });
export const useLiveState = () =>
  useSyncExternalStore(
    subscribe,
    () => state,
    () => INITIAL,
  );

/**
 * Keeps `initial` fresh by polling `/api/view/<path>`. State only changes when the answer does,
 * so focus, scroll and open sections survive. An undefined path stops it.
 */
export function useLive<T>(path: string | undefined, initial: T): [T, () => void] {
  const { paused } = useLiveState();
  const [data, setData] = useState(initial);
  const [source, setSource] = useState(initial);
  const lastText = useRef('');
  const hasData = useRef(initial !== undefined);
  const poll = useRef<() => void>(() => {});

  // The server sent newer data: another page or range, or a refresh.
  if (source !== initial) {
    setSource(initial);
    setData(initial);
  }

  useEffect(() => {
    if (!path) return;
    lastText.current = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: AbortController | undefined;
    let stopped = false;

    const schedule = (delay: number) => {
      clearTimeout(timer);
      if (!stopped && !paused && !document.hidden) timer = setTimeout(run, delay);
    };
    const run = async () => {
      request?.abort();
      const current = new AbortController();
      request = current;
      try {
        const response = await fetch(`/api/view/${path}`, { signal: current.signal });
        const text = await response.text();
        if (current.signal.aborted) return;
        if (response.status === 401) return window.location.assign('/sign-in?reason=revoked');
        // Gone, or not written yet when there is nothing on screen.
        if (response.status === 404) {
          return hasData.current ? window.location.reload() : schedule(INTERVAL_MS);
        }
        if (!response.ok) throw new Error(`view answered ${response.status}`);
        if (state.failingSince) update({ failingSince: undefined });
        if (text !== lastText.current) {
          lastText.current = text;
          hasData.current = true;
          setData(JSON.parse(text) as T);
        }
        schedule(INTERVAL_MS);
      } catch {
        if (current.signal.aborted) return;
        if (!state.failingSince) update({ failingSince: Date.now() });
        schedule(RETRY_MS);
      }
    };
    const onVisibility = () => (document.hidden ? clearTimeout(timer) : schedule(0));

    poll.current = run;
    schedule(INTERVAL_MS);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stopped = true;
      clearTimeout(timer);
      request?.abort();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [path, paused]);

  return [data, useCallback(() => poll.current(), [])];
}

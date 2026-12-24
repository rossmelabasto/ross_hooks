import type { Api } from './api';

const MAX_ENTRIES = 500;

/**
 * Lets many visitors share the reads of one API. Unlike the cache of `fetch`, it never answers
 * with something older than `ttlMs`: after a quiet night the first visitor gets today's data.
 */
export function shareReads(api: Api, ttlMs: number, now: () => number = Date.now): Api {
  const entries = new Map<string, { at: number; answer: Promise<unknown> }>();
  return <T>(...[method, path, body]: Parameters<Api>): Promise<T> => {
    if (method !== 'GET') return api<T>(method, path, body);
    const saved = entries.get(path);
    if (saved && now() - saved.at < ttlMs) return saved.answer as Promise<T>;
    const answer = api<T>(method, path);
    entries.delete(path);
    entries.set(path, { at: now(), answer });
    if (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
    answer.catch(() => {
      if (entries.get(path)?.answer === answer) entries.delete(path);
    });
    return answer;
  };
}

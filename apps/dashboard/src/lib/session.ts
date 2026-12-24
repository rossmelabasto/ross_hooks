import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { type Api, createApi } from './api';
import { API_KEY_PATTERN, SESSION_COOKIE } from './session-cookie';
import { shareReads } from './shared-api';

/** Every visitor of the demo sees the same data, so an open tab costs nothing extra. */
const DEMO_CACHE_MS = 10_000;
let demoApi: { key: string; api: Api } | undefined;

export interface Session {
  key: string;
  demo: boolean;
}

/** A read-only key. When it is set, whoever is not signed in sees the demo. */
export const demoKey = (): string | undefined => {
  const key = process.env.HOOKS_DEMO_KEY;
  return key && API_KEY_PATTERN.test(key) ? key : undefined;
};

export async function readSession(): Promise<Session | undefined> {
  const own = (await cookies()).get(SESSION_COOKIE)?.value;
  if (own && API_KEY_PATTERN.test(own)) return { key: own, demo: false };
  const key = demoKey();
  return key ? { key, demo: true } : undefined;
}

export function apiFor({ key, demo }: Session): Api {
  if (!demo) return createApi(key);
  if (demoApi?.key !== key) demoApi = { key, api: shareReads(createApi(key), DEMO_CACHE_MS) };
  return demoApi.api;
}

export async function requireSession(): Promise<Session> {
  return (await readSession()) ?? redirect('/sign-in');
}

export const requireApi = async (): Promise<Api> => apiFor(await requireSession());

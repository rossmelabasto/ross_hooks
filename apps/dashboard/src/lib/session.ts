import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { type Api, createApi } from './api';
import { API_KEY_PATTERN, SESSION_COOKIE } from './session-cookie';

export async function readKey(): Promise<string | undefined> {
  const value = (await cookies()).get(SESSION_COOKIE)?.value;
  return value && API_KEY_PATTERN.test(value) ? value : undefined;
}

export async function requireApi(): Promise<Api> {
  const key = await readKey();
  if (!key) redirect('/sign-in');
  return createApi(key);
}

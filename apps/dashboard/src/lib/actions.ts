'use server';

import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { type Api, ApiError, createApi } from './api';
import { capitalize } from './format';
import { isSameOrigin } from './same-origin';
import { apiFor, requireSession } from './session';
import { API_KEY_PATTERN, SESSION_COOKIE, sessionCookieOptions } from './session-cookie';
import type { Delivery, PublicEndpoint } from './types';
import { ENDPOINT_ID, EVENT_ID } from './views';

export type EndpointField = 'url' | 'description' | 'eventTypes';
export type Result<T = undefined> =
  | { ok: true; data: T }
  | { ok: false; message: string; fields?: Partial<Record<EndpointField, string>> };

const failure = (message: string) => ({ ok: false as const, message });

async function assertSameOrigin() {
  if (!isSameOrigin(await headers())) throw new Error('cross-origin request refused');
}

async function mutate<T>(run: (api: Api) => Promise<T>): Promise<Result<T>> {
  await assertSameOrigin();
  const session = await requireSession();
  if (session.demo) return failure('The demo is read-only.');
  const api = apiFor(session);
  try {
    return { ok: true, data: await run(api) };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 401) redirect('/sign-in?reason=revoked');
    if (error.status === 0) {
      return failure(
        'The API did not answer. The change may not have been saved: check and retry.',
      );
    }
    const fields: Partial<Record<EndpointField, string>> = {};
    for (const { path, message } of error.details) {
      const field = path.split('.')[0];
      if (field === 'url' || field === 'description' || field === 'eventTypes') {
        fields[field] ??= message;
      }
    }
    return { ok: false, message: `${capitalize(error.message).replace(/\.$/, '')}.`, fields };
  }
}

// Arguments of a server action come from the browser, whatever their type says.
function id(pattern: RegExp, value: unknown): string {
  if (typeof value === 'string' && pattern.test(value)) return value;
  throw new Error('invalid id');
}
const eventId = (value: unknown) => id(EVENT_ID, value);
const endpointId = (value: unknown) => id(ENDPOINT_ID, value);

export async function signIn(_previous: string | undefined, form: FormData): Promise<string> {
  await assertSameOrigin();
  const key = String(form.get('key') ?? '').trim();
  if (!key) return 'Paste your API key.';
  if (!API_KEY_PATTERN.test(key)) {
    return 'That is not a ross_hooks key. Keys start with rhk_ and have 36 characters.';
  }
  try {
    await createApi(key)('GET', '/v1/me');
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 401) return 'The API does not know this key. It may have been revoked.';
    if (error.status === 0) return 'The API did not answer, so the key could not be checked.';
    return `The API could not check the key (${error.status}). Try again in a moment.`;
  }
  const production = process.env.NODE_ENV === 'production';
  (await cookies()).set(SESSION_COOKIE, key, sessionCookieOptions(production));
  redirect('/');
}

export async function signOut() {
  await assertSameOrigin();
  (await cookies()).delete(SESSION_COOKIE);
  redirect('/sign-in');
}

export async function replayDelivery(event: string, endpoint: string) {
  return mutate((api) =>
    api<{ delivery: Delivery }>(
      'POST',
      `/v1/events/${eventId(event)}/deliveries/${endpointId(endpoint)}/replay`,
    ),
  );
}

export async function replayAllFailed(endpoint?: string) {
  return mutate((api) =>
    api<{ replayed: number; hasMore: boolean }>('POST', '/v1/deliveries/dead/replay', {
      endpointId: endpoint === undefined ? undefined : endpointId(endpoint),
    }),
  );
}

function endpointInput(form: FormData) {
  const eventTypes = String(form.get('eventTypes') ?? '')
    .split(/[\s,]+/)
    .filter(Boolean);
  return {
    url: String(form.get('url') ?? '').trim(),
    description: String(form.get('description') ?? '').trim(),
    eventTypes: eventTypes.length > 0 ? eventTypes : ['*'],
  };
}

export async function createEndpoint(form: FormData) {
  return mutate((api) =>
    api<{ endpoint: PublicEndpoint; secret: string }>('POST', '/v1/endpoints', endpointInput(form)),
  );
}

export async function updateEndpoint(endpoint: string, form: FormData) {
  return mutate((api) =>
    api<{ endpoint: PublicEndpoint }>(
      'PATCH',
      `/v1/endpoints/${endpointId(endpoint)}`,
      endpointInput(form),
    ),
  );
}

export async function setEndpointStatus(endpoint: string, status: 'active' | 'paused') {
  return mutate((api) =>
    api<{ endpoint: PublicEndpoint }>('PATCH', `/v1/endpoints/${endpointId(endpoint)}`, { status }),
  );
}

export async function revealSecret(endpoint: string) {
  return mutate((api) =>
    api<{ secret: string }>('GET', `/v1/endpoints/${endpointId(endpoint)}/secret`),
  );
}

export async function rotateSecret(endpoint: string) {
  return mutate((api) =>
    api<{ secret: string; previousExpiresAt: string }>(
      'POST',
      `/v1/endpoints/${endpointId(endpoint)}/rotate-secret`,
    ),
  );
}

export async function sendTestEvent(endpoint: string) {
  return mutate((api) => api<{ id: string }>('POST', `/v1/endpoints/${endpointId(endpoint)}/test`));
}

export async function deleteEndpoint(endpoint: string) {
  return mutate((api) => api<undefined>('DELETE', `/v1/endpoints/${endpointId(endpoint)}`));
}

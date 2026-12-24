import { notFound, redirect } from 'next/navigation';
import { type Api, ApiError } from './api';
import { requireApi } from './session';

/** Loads a screen on the server. Undefined means the API is down or broken. */
export async function load<T>(view: (api: Api) => Promise<T>): Promise<T | undefined> {
  const api = await requireApi();
  try {
    return await view(api);
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 401) redirect('/sign-in?reason=revoked');
    if (error.status === 404) notFound();
    return undefined;
  }
}

import { ApiError } from '@/lib/api';
import { apiFor, readSession } from '@/lib/session';
import { resolveView } from '@/lib/views';

const reply = (status: number, body: unknown) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export async function GET(request: Request, { params }: RouteContext<'/api/view/[...path]'>) {
  const search = Object.fromEntries(new URL(request.url).searchParams);
  const load = resolveView((await params).path, search);
  if (!load) return reply(404, { error: 'not_found' });
  const session = await readSession();
  if (!session) return reply(401, { error: 'unauthorized' });
  try {
    return reply(200, await load(apiFor(session)));
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return reply(error.status || 502, { error: error.code });
  }
}

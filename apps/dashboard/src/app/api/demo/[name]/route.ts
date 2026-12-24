import { demoReceivers, eventTime } from '@/lib/demo-receivers';
import { demoKey } from '@/lib/session';

const MAX_BYTES = 16 * 1024;

export async function POST(request: Request, { params }: RouteContext<'/api/demo/[name]'>) {
  const { name } = await params;
  const receiver = Object.hasOwn(demoReceivers, name) ? demoReceivers[name] : undefined;
  if (!demoKey() || !receiver) return new Response('not found', { status: 404 });
  if (Number(request.headers.get('content-length') ?? Number.POSITIVE_INFINITY) > MAX_BYTES) {
    return new Response('too large', { status: 413 });
  }
  return receiver(eventTime(await request.text()), Date.now());
}

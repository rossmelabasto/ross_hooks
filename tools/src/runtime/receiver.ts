import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { verify } from '@ross-hooks/signature';

export interface Received {
  path: string;
  id: string;
  headers: IncomingHttpHeaders;
  body: string;
  signatureOk: boolean;
  at: number;
}

export type Behaviour = (received: Received, timesSeen: number) => number | 'hang' | 'drop';

/** A stand-in for a customer's server that can be told to misbehave. */
export async function startReceiver(
  behaviour: Behaviour,
  options: { port?: number; secretFor?: (path: string) => string | undefined; body?: string } = {},
) {
  const received: Received[] = [];
  const seen = new Map<string, number>();
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    const path = req.url ?? '/';
    const secret = options.secretFor?.(path);
    let signatureOk = false;
    try {
      if (secret) signatureOk = verify(secret, req.headers, body).id.length > 0;
    } catch {
      signatureOk = false;
    }
    const entry = {
      path,
      id: String(req.headers['webhook-id'] ?? ''),
      headers: req.headers,
      body,
      signatureOk,
      at: Date.now(),
    };
    received.push(entry);
    const key = `${path}|${entry.id}`;
    const times = (seen.get(key) ?? 0) + 1;
    seen.set(key, times);
    const answer = behaviour(entry, times);
    if (answer === 'hang') return;
    if (answer === 'drop') return void req.socket.destroy();
    res.writeHead(answer, { 'content-type': 'text/plain' }).end(options.body ?? `answer ${answer}`);
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    received,
    stop: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

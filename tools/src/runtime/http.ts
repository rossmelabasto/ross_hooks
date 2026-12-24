import { createServer, type Server } from 'node:http';
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';

/** Translates plain HTTP to the event an API Gateway HTTP API sends, and back. */
export function serveApi(
  handler: (event: APIGatewayProxyEventV2) => Promise<APIGatewayProxyStructuredResultV2>,
  port: number,
): Promise<Server> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const url = new URL(req.url ?? '/', 'http://local');
    const query = Object.fromEntries(url.searchParams);
    const result = await handler({
      version: '2.0',
      routeKey: '$default',
      rawPath: url.pathname,
      rawQueryString: url.search.slice(1),
      headers: Object.fromEntries(
        Object.entries(req.headers).map(([name, value]) => [name, String(value)]),
      ),
      queryStringParameters: Object.keys(query).length > 0 ? query : undefined,
      requestContext: {
        requestId: crypto.randomUUID(),
        http: { method: req.method ?? 'GET', path: url.pathname },
      },
      body: Buffer.concat(chunks).toString('utf8') || undefined,
      isBase64Encoded: false,
    } as unknown as APIGatewayProxyEventV2);
    res.writeHead(result.statusCode ?? 200, result.headers as Record<string, string>);
    res.end(result.body);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

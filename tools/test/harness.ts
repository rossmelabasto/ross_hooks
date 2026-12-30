import { createApi, createDeliverer, createDispatcher, depsFromEnv } from '@ross-hooks/functions';
import {
  type Behaviour,
  createLocalResources,
  pollQueue,
  pollStream,
  type Runner,
  serveApi,
  startReceiver,
  useLocalAws,
} from '../src/runtime/index.ts';

export interface HarnessOptions {
  behaviour?: Behaviour;
  receiverBody?: string;
  retrySchedule?: string;
  timeoutMs?: number;
  leaseMs?: number;
  disableAfter?: number;
  visibilityTimeoutSeconds?: number;
  workers?: number;
  wrapDeliver?: (deliver: ReturnType<typeof createDeliverer>) => ReturnType<typeof createDeliverer>;
  wrapDispatch?: (d: ReturnType<typeof createDispatcher>) => ReturnType<typeof createDispatcher>;
}

/** The whole system, in one process, against the emulators. */
export async function startHarness(options: HarnessOptions = {}) {
  useLocalAws();
  const name = `test-${crypto.randomUUID().slice(0, 8)}`;
  const resources = await createLocalResources(name, {
    visibilityTimeoutSeconds: options.visibilityTimeoutSeconds ?? 2,
  });
  Object.assign(process.env, {
    TABLE_NAME: resources.tableName,
    DELIVERIES_QUEUE_URL: resources.deliveriesUrl,
    DIAGNOSES_QUEUE_URL: resources.diagnosesUrl,
    ALLOW_PRIVATE_TARGETS: 'true',
    RETRY_SCHEDULE_SECONDS: options.retrySchedule ?? '0.1,0.1,0.1',
    DELIVERY_TIMEOUT_MS: String(options.timeoutMs ?? 1000),
    LEASE_MS: String(options.leaseMs ?? 1500),
    DISABLE_AFTER: String(options.disableAfter ?? 100),
  });
  const deps = depsFromEnv();
  const { apiKey, app } = await deps.store.createApp('test');
  const secrets = new Map<string, string>();
  const receiver = await startReceiver(options.behaviour ?? (() => 200), {
    secretFor: (path) => secrets.get(path),
    body: options.receiverBody,
  });
  const server = await serveApi(createApi(deps), 0);
  const address = server.address() as { port: number };
  const deliver = createDeliverer(deps);
  const dispatch = createDispatcher(deps);
  const runners: Runner[] = [
    pollStream(resources.streamArn, options.wrapDispatch?.(dispatch) ?? dispatch),
    pollQueue(resources.deliveriesUrl, options.wrapDeliver?.(deliver) ?? deliver, {
      workers: options.workers ?? 4,
    }),
  ];

  const call = async (
    method: string,
    path: string,
    body?: unknown,
    headers = {},
    // biome-ignore lint/suspicious/noExplicitAny: tests read many different answers
  ): Promise<{ status: number; body: any }> => {
    const res = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method,
      headers: { authorization: `Bearer ${apiKey}`, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  };

  return {
    app,
    apiKey,
    url: `http://127.0.0.1:${address.port}`,
    call,
    deps,
    receiver,
    resources,
    async endpoint(path: string, eventTypes = ['*']): Promise<string> {
      const { body } = await call('POST', '/v1/endpoints', {
        url: receiver.url + path,
        eventTypes,
      });
      secrets.set(path, body.secret);
      return body.endpoint.id;
    },
    async stop() {
      await Promise.all(runners.map((runner) => runner.stop()));
      await receiver.stop();
      await new Promise((resolve) => server.close(resolve));
      await resources.destroy();
    },
  };
}

export async function until<T>(
  what: string,
  check: () => Promise<T | undefined | false>,
  ms = 20_000,
): Promise<T> {
  const limit = Date.now() + ms;
  while (Date.now() < limit) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw new Error(`timed out waiting until ${what}`);
}

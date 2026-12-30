import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { RossHooks, verifyWebhook } from 'ross-hooks';
import { createServer } from 'ross-hooks-mcp/server';
import { afterEach, expect, it } from 'vitest';
import { startHarness, until } from './harness.ts';

let system: Awaited<ReturnType<typeof startHarness>>;
let client: Client | undefined;
afterEach(async () => {
  await client?.close();
  await system.stop();
});

it('publishes once even when the answer is lost, and the receiver can check the signature', async () => {
  system = await startHarness();
  let lost = 0;
  const hooks = new RossHooks({
    ...system,
    fetch: async (...args) => {
      const response = await fetch(...args);
      // The API did its work, but the client never finds out.
      if (lost++ === 0) throw new TypeError('connection reset');
      return response;
    },
  });
  const { endpoint, secret } = (
    await system.call('POST', '/v1/endpoints', { url: `${system.receiver.url}/in` })
  ).body;
  const { id, duplicate } = await hooks.publish('invoice.paid', { total: 10 });
  expect(duplicate).toBe(true);
  expect((await hooks.listEvents()).items).toHaveLength(1);

  await until('it is delivered', async () => {
    return (await hooks.getEvent(id)).deliveries[0]?.status === 'delivered';
  });
  expect((await hooks.listEndpoints()).map((e) => e.id)).toEqual([endpoint.id]);
  const [received] = system.receiver.received;
  expect(verifyWebhook(secret, received!.headers, received!.body).id).toBe(id);
});

it('lets an assistant find a failure and send it again', async () => {
  let broken = true;
  system = await startHarness({ behaviour: () => (broken ? 500 : 200), retrySchedule: '0.1' });
  const hooks = new RossHooks(system);
  await system.endpoint('/down');
  await hooks.publish('invoice.paid', { total: 10 });
  await until('it gives up', async () => (await hooks.listFailed()).items.length === 1);

  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(hooks, { allowReplays: true }).connect(b);
  client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(a);
  const call = async (name: string, args = {}) => {
    const { content, isError } = await client!.callTool({ name, arguments: args });
    expect(isError ?? false).toBe(false);
    return JSON.parse(content[0]?.type === 'text' ? content[0].text : '');
  };

  const { deliveries } = await call('list_failed_deliveries');
  expect(deliveries).toEqual([
    expect.objectContaining({ event_type: 'invoice.paid', last_status_code: 500, attempts: 2 }),
  ]);
  broken = false;
  const { event_id, endpoint_id } = deliveries[0];
  await call('replay_delivery', { event_id, endpoint_id });
  await until('it is delivered', async () => {
    return (await call('get_event', { event_id })).deliveries[0].status === 'delivered';
  });
  expect((await call('list_failed_deliveries')).deliveries).toEqual([]);
});

it('creates, lists and deletes heartbeats', async () => {
  system = await startHarness();
  const hooks = new RossHooks(system);
  await expect(hooks.beat('backup', { everyMinutes: 1 })).rejects.toMatchObject({ status: 422 });
  await hooks.beat('nightly-backup', { everyMinutes: 1440 });
  expect(await hooks.listHeartbeats()).toEqual([
    expect.objectContaining({ name: 'nightly-backup', status: 'up', graceMinutes: 10 }),
  ]);
  expect((await system.call('DELETE', '/v1/heartbeats/nightly-backup')).status).toBe(204);
  expect((await system.call('DELETE', '/v1/heartbeats/nightly-backup')).status).toBe(404);
});

import type { Outgoing } from '@ross-hooks/core';
import { expect, it } from 'vitest';
import type { Deps } from '../src/env.ts';
import { createDeliverer } from '../src/index.ts';

const now = Date.parse('2026-12-24T10:00:00Z');

it('puts an early message back under the same app, with the time that is left', async () => {
  const sent: Outgoing[] = [];
  const deliver = createDeliverer({
    deliveries: { send: async (messages: Outgoing[]) => void sent.push(...messages) },
    config: {},
    now: () => now,
  } as unknown as Deps);
  const message = { appId: 'app', eventId: 'e', endpointId: 'ep', seq: 1, notBefore: now + 60_000 };
  const Records = [{ messageId: 'm', body: JSON.stringify(message) }];
  expect(await deliver({ Records } as never)).toEqual({ batchItemFailures: [] });
  expect(sent).toEqual([{ body: message, delaySeconds: 60, groupId: 'app' }]);
});

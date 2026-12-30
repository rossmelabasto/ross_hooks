import type { Store } from '@ross-hooks/core';
import { beforeEach, expect, it, vi } from 'vitest';
import { reconcileAll } from '../src/index.ts';

const now = Date.parse('2026-12-24T10:00:00Z');
const options = { sinceMs: 86_400_000, stuckAfterMs: 3_600_000, now };
const hoursAgo = (hours: number) => new Date(now - hours * 3_600_000).toISOString();

let checked: string[];
let broken: string | undefined;
let store: Store;

beforeEach(() => {
  for (const level of ['info', 'warn', 'error', 'log'] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
  checked = [];
  broken = undefined;
  store = {
    // Two pages, to prove that the second one is read.
    listApps: async (_limit: number, cursor?: string) =>
      cursor ? { items: [{ id: 'c' }] } : { items: [{ id: 'a' }, { id: 'b' }], cursor: 'next' },
    listEndpoints: async () => [],
    listEvents: async (appId: string) => {
      if (appId === broken) throw new Error('table is down');
      return {
        items: [
          { id: `${appId}-new`, createdAt: hoursAgo(0.5), endpointCount: 1 },
          { id: `${appId}-stuck`, createdAt: hoursAgo(2), endpointCount: 1 },
          { id: `${appId}-old`, createdAt: hoursAgo(25), endpointCount: 1 },
        ],
      };
    },
    getEventDetail: async (_appId: string, id: string) => {
      checked.push(id);
      return { deliveries: [{ eventId: id }] };
    },
    rescheduleStuck: async () => true,
  } as unknown as Store;
});

it('checks every app, and only the events that can be stuck', async () => {
  await reconcileAll(store, options);
  expect(checked.sort()).toEqual(['a-stuck', 'b-stuck', 'c-stuck']);
});

it('goes on when one app fails, and still reports the failure', async () => {
  broken = 'b';
  await expect(reconcileAll(store, options)).rejects.toThrow('b: Error: table is down');
  expect(checked.sort()).toEqual(['a-stuck', 'c-stuck']);
});

it('stops before its time ends, and does not call that a success', async () => {
  let asked = 0;
  const outOfTime = () => ++asked > 4;
  await expect(reconcileAll(store, { ...options, outOfTime })).rejects.toThrow('out of time');
  expect(checked).toHaveLength(1);
});

it('has nothing to do without apps', async () => {
  store.listApps = async () => ({ items: [] });
  await expect(reconcileAll(store, options)).resolves.toBeUndefined();
});

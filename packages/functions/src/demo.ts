import { randomInt } from 'node:crypto';
import type { Store } from '@ross-hooks/core';
import { receiveBeat } from './heartbeats.ts';

const pick = <T>(options: readonly T[]): T => options[randomInt(options.length)]!;
const id = (prefix: string) => `${prefix}-${randomInt(1000, 10_000)}`;

const EVENTS = {
  'invoice.paid': () => ({ invoiceId: id('INV'), total: pick([49, 120, 310]), currency: 'USD' }),
  'order.shipped': () => ({ orderId: id('ORD'), carrier: pick(['DHL', 'FedEx', 'UPS']) }),
  'customer.updated': () => ({ customerId: id('CUS'), field: pick(['email', 'address']) }),
  'report.ready': () => ({
    reportId: id('REP'),
    period: new Date().toISOString().slice(0, 7),
    pages: randomInt(4, 40),
  }),
};
type EventType = keyof typeof EVENTS;

// Most traffic works. The last two always fail, so the demo has something to look into.
const MIX: readonly EventType[] = [
  ...Array<EventType>(9).fill('invoice.paid'),
  ...Array<EventType>(9).fill('order.shipped'),
  'customer.updated',
  'report.ready',
];

/** Receivers served by the dashboard, under `/api/demo/`. All data is made up. */
export const DEMO_ENDPOINTS = [
  { path: 'billing', description: 'Billing', eventTypes: ['invoice.*'] },
  { path: 'fulfilment', description: 'Order fulfilment', eventTypes: ['order.*'] },
  { path: 'crm', description: 'CRM sync', eventTypes: ['customer.*'] },
  { path: 'archive', description: 'Report archive', eventTypes: ['report.*'] },
];

export async function createDemo(store: Store, dashboardUrl: string) {
  const { app } = await store.createApp('Demo store');
  for (const { path, ...endpoint } of DEMO_ENDPOINTS) {
    const url = new URL(`/api/demo/${path}`, dashboardUrl).href;
    await store.createEndpoint(app.id, { ...endpoint, url });
  }
  const readOnlyKey = (await store.createKey(app.id, 'read'))!;
  return { app, readOnlyKey };
}

/** Two jobs that report themselves: one always does, the other goes silent now and then. */
async function runDemoJobs(store: Store, appId: string) {
  const schedule = { everyMinutes: 20, graceMinutes: 10 };
  await receiveBeat(store, appId, 'inventory-sync', schedule);
  if (randomInt(3) > 0) await receiveBeat(store, appId, 'report-export', schedule);
}

/** One step of the demo: a new event, its jobs, and the endpoints that failed too much turned back on. */
export async function runDemo(store: Store, appId: string, type: EventType = pick(MIX)) {
  for (const endpoint of await store.listEndpoints(appId)) {
    if (endpoint.status === 'disabled') {
      await store.updateEndpoint(appId, endpoint.id, { status: 'active' });
    }
  }
  await store.publish(appId, { type, data: EVENTS[type]() });
  await runDemoJobs(store, appId);
}

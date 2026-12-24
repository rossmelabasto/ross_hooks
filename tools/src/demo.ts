import { readFileSync } from 'node:fs';

/** Fills the local system with believable traffic: `pnpm demo [events]`. */
const { apiUrl, apiKey, receiverUrl } = JSON.parse(
  readFileSync(new URL('../../.local/dev.json', import.meta.url), 'utf8'),
) as Record<'apiUrl' | 'apiKey' | 'receiverUrl', string>;

const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const res = await fetch(apiUrl + path, {
    method,
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
};

const wanted = [
  { path: '/ok', description: 'Billing service', eventTypes: ['invoice.*'] },
  {
    path: '/flaky',
    description: 'Order fulfilment (recovers on the third try)',
    eventTypes: ['order.*'],
  },
  { path: '/unauthorized', description: 'CRM sync (expired token)', eventTypes: ['user.*'] },
  {
    path: '/slow',
    description: 'Legacy ERP (never answers in time)',
    eventTypes: ['invoice.paid'],
  },
];
const { items } = await call<{ items: { url: string }[] }>('GET', '/v1/endpoints');
for (const { path, ...endpoint } of wanted) {
  const url = receiverUrl + path;
  if (!items.some((item) => item.url === url))
    await call('POST', '/v1/endpoints', { url, ...endpoint });
}

const pick = <T>(options: readonly T[]): T => options[Math.floor(Math.random() * options.length)]!;
const makers = {
  'invoice.paid': () => ({
    invoiceId: `INV-${1000 + Math.floor(Math.random() * 9000)}`,
    total: pick([49, 120, 310]),
    currency: 'USD',
  }),
  'invoice.created': () => ({
    invoiceId: `INV-${1000 + Math.floor(Math.random() * 9000)}`,
    total: pick([49, 120, 310]),
    currency: 'USD',
  }),
  'order.shipped': () => ({
    orderId: `ORD-${Math.floor(Math.random() * 9999)}`,
    carrier: pick(['DHL', 'FedEx']),
  }),
  'user.created': () => ({
    userId: `usr_${Math.floor(Math.random() * 9999)}`,
    plan: pick(['free', 'pro']),
  }),
};
const types = Object.keys(makers) as (keyof typeof makers)[];
const count = Number(process.argv[2] ?? 20);
for (let i = 0; i < count; i++) {
  const type = pick(types);
  await call('POST', '/v1/events', { type, data: makers[type]() });
  await new Promise((resolve) => setTimeout(resolve, 100));
}
console.info(`sent ${count} events`);

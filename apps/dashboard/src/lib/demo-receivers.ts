const RECOVERS_AFTER_MS = 60_000;

const text = (status: number, body: string, headers?: HeadersInit) =>
  new Response(body, { status, headers });

/** Stand-ins for the systems of a customer. They keep nothing and trust nothing they receive. */
export const demoReceivers: Record<string, (sentAt: number, now: number) => Response> = {
  billing: () => text(200, 'stored'),
  // Down for the first minute of every event, so its first retries fail and a later one works.
  fulfilment: (sentAt, now) =>
    now - sentAt < RECOVERS_AFTER_MS
      ? text(503, 'warehouse system restarting', { 'retry-after': '20' })
      : text(200, 'queued for picking'),
  crm: () => text(401, 'access token expired, request a new one'),
  archive: () => text(500, 'cannot write file: disk quota exceeded'),
};

/** When the event was published, or 0 if the body does not say. */
export function eventTime(body: string): number {
  try {
    return Date.parse((JSON.parse(body) as { timestamp: string }).timestamp) || 0;
  } catch {
    return 0;
  }
}

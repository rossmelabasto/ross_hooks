import { cpus } from 'node:os';
import { startHarness } from '../test/harness.ts';

/**
 * Time from publishing an event to the receiver getting it, at a steady rate:
 * `pnpm bench [events] [per second]`. DynamoDB Local handles about 70 writes per second, so
 * pushing harder measures the emulator and not this code.
 */
const EVENTS = Number(process.argv[2] ?? 100);
const PER_SECOND = Number(process.argv[3] ?? 5);

const percentile = (sorted: number[], p: number) => sorted[Math.ceil(sorted.length * p) - 1]!;
const summary = (values: number[]) => {
  const sorted = values.toSorted((a, b) => a - b);
  const [p50, p95, p99] = [0.5, 0.95, 0.99].map((p) => Math.round(percentile(sorted, p)));
  return { p50, p95, p99 };
};

console.info = () => {}; // one log line per attempt would be measured too
const system = await startHarness();
await system.endpoint('/bench');

const publishMs: number[] = [];
const publishedAt = new Map<string, number>();
const publish = async (n: number) => {
  const wall = Date.now();
  const from = performance.now();
  const { body } = await system.call('POST', '/v1/events', { type: 'bench.event', data: { n } });
  publishMs.push(performance.now() - from);
  publishedAt.set(body.id, wall);
};
const pending: Promise<void>[] = [];
for (let n = 0; n < EVENTS; n++) {
  pending.push(publish(n));
  await new Promise((resolve) => setTimeout(resolve, 1000 / PER_SECOND));
}
await Promise.all(pending);
while (new Set(system.receiver.received.map((r) => r.id)).size < EVENTS) {
  await new Promise((resolve) => setTimeout(resolve, 50));
}
const endToEndMs = system.receiver.received.map((r) => r.at - publishedAt.get(r.id)!);

process.stdout.write(
  `${JSON.stringify(
    {
      cpu: cpus()[0]?.model,
      events: EVENTS,
      perSecond: PER_SECOND,
      publishMs: summary(publishMs),
      endToEndMs: summary(endToEndMs),
      duplicates: system.receiver.received.length - EVENTS,
    },
    null,
    2,
  )}\n`,
);
await system.stop();

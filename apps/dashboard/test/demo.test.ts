import { describe, expect, it, vi } from 'vitest';
import type { Api } from '../src/lib/api';
import { demoReceivers, eventTime } from '../src/lib/demo-receivers';
import { shareReads } from '../src/lib/shared-api';

describe('demo receivers', () => {
  it('recovers one minute after the event', () => {
    expect(demoReceivers.fulfilment!(0, 59_000).status).toBe(503);
    expect(demoReceivers.fulfilment!(0, 60_000).status).toBe(200);
  });

  it('reads the time of the event, and survives anything else', () => {
    expect(eventTime('{"timestamp":"2026-12-24T10:00:00.000Z"}')).toBe(1_798_106_400_000);
    for (const body of ['', 'null', '[]', '{"timestamp":5e99}', '<xml>']) {
      expect(Number.isFinite(eventTime(body)), body).toBe(true);
    }
  });
});

describe('shared reads', () => {
  const setup = () => {
    let now = 0;
    const api = vi.fn(async (_method: string, path: string) => `${path} ${now}`);
    const shared = shareReads(api as unknown as Api, 10_000, () => now);
    const wait = (ms: number) => {
      now += ms;
    };
    return { api, shared, wait };
  };

  it('asks once for visitors that arrive together, and again after 10 seconds', async () => {
    const { api, shared, wait } = setup();
    await Promise.all([shared('GET', '/a'), shared('GET', '/a'), shared('GET', '/b')]);
    expect(api).toHaveBeenCalledTimes(2);
    wait(9_999);
    expect(await shared('GET', '/a')).toBe('/a 0');
    wait(1);
    expect(await shared('GET', '/a')).toBe('/a 10000');
  });

  it('does not remember errors or changes', async () => {
    const { api, shared } = setup();
    api.mockRejectedValueOnce(new Error('down'));
    await expect(shared('GET', '/a')).rejects.toThrow('down');
    expect(await shared('GET', '/a')).toBe('/a 0');
    await shared('POST', '/a');
    await shared('POST', '/a');
    expect(api).toHaveBeenCalledTimes(4);
  });
});

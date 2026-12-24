import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DiagnosisNote } from '@/components/delivery-timeline';
import { describeOutcome, timeline } from '@/lib/delivery';
import { summarize, verdict } from '@/lib/health';
import { total } from '@/lib/stats';
import type { Attempt, Delivery, Diagnosis, PublicEndpoint } from '@/lib/types';

const at = (seconds: number) => new Date(Date.UTC(2026, 11, 24, 12, 0, seconds)).toISOString();
const attempt = (n: number, second: number): Attempt => ({
  appId: 'app',
  eventId: 'evt',
  endpointId: 'ep',
  n,
  startedAt: at(second),
  durationMs: 500,
  outcome: 'retryable',
  statusCode: 503,
});
const delivery = (values: Partial<Delivery>): Delivery => ({
  appId: 'app',
  eventId: 'evt',
  endpointId: 'ep',
  eventType: 'order.shipped',
  status: 'dead',
  seq: 1,
  attempts: 0,
  totalAttempts: 0,
  nextAttemptAt: at(0),
  createdAt: at(0),
  updatedAt: at(0),
  ...values,
});
const endpoint = (id: string, values: Partial<PublicEndpoint> = {}): PublicEndpoint => ({
  id,
  appId: 'app',
  url: `https://example.com/${id}`,
  description: '',
  eventTypes: ['*'],
  status: 'active',
  consecutiveFailures: 0,
  createdAt: at(0),
  updatedAt: at(0),
  ...values,
});
const hour = (attempts: number, failedAttempts: number) => ({
  hour: '2026-12-24T12',
  ...total([]),
  attempts,
  failedAttempts,
});

describe('timeline', () => {
  it('sorts attempts, measures waits and marks where a replay started', () => {
    const steps = timeline(delivery({ attempts: 1, totalAttempts: 3 }), [
      attempt(3, 60),
      attempt(1, 0),
      attempt(2, 3),
      { ...attempt(1, 0), endpointId: 'other' },
    ]);
    expect(steps.map((step) => [step.attempt.n, step.waitedMs, step.replayed])).toEqual([
      [1, undefined, false],
      [2, 2500, false],
      [3, 56_500, true],
    ]);
  });
  it('marks no replay in a first cycle', () => {
    const steps = timeline(delivery({ attempts: 2, totalAttempts: 2 }), [
      attempt(1, 0),
      attempt(2, 3),
    ]);
    expect(steps.some((step) => step.replayed)).toBe(false);
  });
});

it('describes results in words', () => {
  expect(
    describeOutcome({ statusCode: 401, errorKind: 'http_status', message: 'HTTP 401' }),
  ).toEqual({ label: 'HTTP 401 Unauthorized', detail: undefined });
  expect(describeOutcome({ statusCode: 599 }).label).toBe('HTTP 599');
  expect(describeOutcome({ errorKind: 'timeout', message: 'no answer in 3000 ms' })).toEqual({
    label: 'Timed out',
    detail: 'no answer in 3000 ms',
  });
});

describe('health', () => {
  const none = { count: 0, more: false };
  it('puts broken endpoints first', () => {
    const list = [
      endpoint('a'),
      endpoint('b', { status: 'paused' }),
      endpoint('c', { consecutiveFailures: 2 }),
      endpoint('d', { status: 'disabled' }),
    ];
    expect(summarize(list, []).map(({ endpoint: { id } }) => id)).toEqual(['d', 'c', 'b', 'a']);
    expect(verdict(list, [], none)).toMatchObject({
      tone: 'bad',
      title: '2 of 4 endpoints need attention',
    });
  });
  it('warns about retries before any endpoint counts a failure', () => {
    expect(verdict([endpoint('a')], [hour(100, 40)], none).tone).toBe('warning');
    expect(verdict([endpoint('a')], [hour(100, 2)], none).tone).toBe('good');
  });
  it('is not good while failed deliveries wait', () => {
    expect(verdict([endpoint('a')], [], { count: 3, more: false }).tone).toBe('warning');
  });
});

describe('DiagnosisNote', () => {
  const diagnosis: Diagnosis = {
    eventId: 'evt',
    endpointId: 'ep',
    category: 'expired_token',
    confidence: 0.934,
    summary: 'The receiver answered <b>401</b>',
    suggestedAction: 'Renew the token, then replay.',
    source: 'rules',
    createdAt: at(0),
  };
  const render = (values: Partial<Diagnosis>) =>
    renderToStaticMarkup(createElement(DiagnosisNote, { diagnosis: { ...diagnosis, ...values } }));

  it('shows the cause, the action and where it comes from', () => {
    const html = render({});
    expect(html).toContain('Likely cause: Expired token');
    expect(html).toContain('Renew the token');
    expect(html).toContain('Matched by a fixed rule · 93% confidence');
  });
  it('says when a model wrote it, and escapes its text', () => {
    const html = render({ source: 'llm', model: 'some-model' });
    expect(html).toContain('Written by a language model (some-model)');
    expect(html).toContain('&lt;b&gt;401');
  });
});

import { marshall } from '@aws-sdk/util-dynamodb';
import type { DynamoDBStreamEvent } from 'aws-lambda';
import { expect, it, vi } from 'vitest';
import { createKafkaSink } from '../src/sink.ts';

const event = (id: string, data: unknown, extra = {}) => ({
  kind: 'event',
  id,
  appId: 'app',
  type: 'order.paid',
  payload: JSON.stringify({ id, type: 'order.paid', data }),
  ...extra,
});
const stream = (...changes: { before?: object; after?: object }[]) =>
  ({
    Records: changes.map(({ before, after }, i) => ({
      dynamodb: {
        SequenceNumber: String(i + 1),
        ...(before && { OldImage: marshall(before) }),
        ...(after && { NewImage: marshall(after) }),
      },
    })),
  }) as unknown as DynamoDBStreamEvent;
const keyOf = (data: unknown) => (data as { orderId?: string } | null)?.orderId;

it('sends new events in the order of the stream, and nothing else', async () => {
  const send = vi.fn(async () => []);
  const answer = await createKafkaSink(
    { send },
    'topic',
    keyOf,
  )(
    stream(
      { after: event('e1', { orderId: 'o1' }) },
      { after: { kind: 'delivery', eventId: 'e1' } },
      { before: event('e1', {}), after: event('e1', {}, { endpointCount: 1 }) },
      { before: event('old', {}) },
      { after: event('e2', {}, { targetEndpointId: 'ep' }) },
      { after: event('e3', null) },
    ),
  );
  expect(answer).toEqual({ batchItemFailures: [] });
  expect(send).toHaveBeenCalledExactlyOnceWith({
    topic: 'topic',
    messages: [
      expect.objectContaining({
        key: 'app/o1',
        value: event('e1', { orderId: 'o1' }).payload,
        headers: { 'webhook-id': 'e1', 'event-type': 'order.paid' },
      }),
      expect.objectContaining({ key: 'app/e3' }),
    ],
  });
});

it('asks for the whole batch again when Kafka does not confirm it', async () => {
  vi.spyOn(console, 'error').mockImplementationOnce(() => {});
  const send = vi.fn(async () => {
    throw new Error('broker down');
  });
  const batch = stream({ after: event('e1', {}) }, { after: event('e2', {}) });
  expect(await createKafkaSink({ send }, 'topic', keyOf)(batch)).toEqual({
    batchItemFailures: [{ itemIdentifier: '1' }],
  });
});

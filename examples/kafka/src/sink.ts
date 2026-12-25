import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import type { KafkaJS } from '@confluentinc/kafka-javascript';
import type { HookEvent } from '@ross-hooks/core';
import type { DynamoDBBatchResponse, DynamoDBStreamEvent } from 'aws-lambda';

/**
 * A second reader of the table's stream that copies every new event to a topic. The API still
 * writes in one place, so an accepted event cannot be missing from Kafka because of a crash.
 *
 * A failed batch is sent again whole, so the topic can hold the same event twice.
 */
export function createKafkaSink(
  producer: Pick<KafkaJS.Producer, 'send'>,
  topic: string,
  keyOf: (data: unknown) => string | undefined,
) {
  return async ({ Records }: DynamoDBStreamEvent): Promise<DynamoDBBatchResponse> => {
    const messages = Records.flatMap(({ dynamodb }) => {
      if (!dynamodb?.NewImage || dynamodb.OldImage) return [];
      if (dynamodb.NewImage.kind?.S !== 'event') return [];
      const event = unmarshall(
        dynamodb.NewImage as Record<string, AttributeValue>,
      ) as unknown as HookEvent;
      if (event.targetEndpointId) return []; // a test of one webhook endpoint
      return {
        // Same key, same partition. The app is part of it, so two apps never share an order.
        key: `${event.appId}/${keyOf(JSON.parse(event.payload).data) ?? event.id}`,
        value: event.payload,
        headers: { 'webhook-id': event.id, 'event-type': event.type },
      };
    });
    try {
      if (messages.length > 0) await producer.send({ topic, messages });
      return { batchItemFailures: [] };
    } catch (error) {
      console.error(JSON.stringify({ message: 'events not sent to Kafka', error: String(error) }));
      return { batchItemFailures: [{ itemIdentifier: Records[0]!.dynamodb!.SequenceNumber! }] };
    }
  };
}

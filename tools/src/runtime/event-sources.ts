import {
  DescribeStreamCommand,
  DynamoDBStreamsClient,
  GetRecordsCommand,
  GetShardIteratorCommand,
} from '@aws-sdk/client-dynamodb-streams';
import {
  ChangeMessageVisibilityCommand,
  DeleteMessageBatchCommand,
  ReceiveMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import type {
  DynamoDBBatchResponse,
  DynamoDBStreamEvent,
  SQSBatchResponse,
  SQSEvent,
} from 'aws-lambda';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface Runner {
  stop(): Promise<void>;
}

/** Does what Lambda's SQS event source does: poll, invoke, and delete only what succeeded. */
export function pollQueue(
  queueUrl: string,
  handler: (event: SQSEvent) => Promise<SQSBatchResponse>,
  options: { workers?: number; batchSize?: number; retryAfterSeconds?: number } = {},
): Runner {
  const sqs = new SQSClient({ endpoint: process.env.SQS_ENDPOINT });
  const aborter = new AbortController();
  const worker = async () => {
    while (!aborter.signal.aborted) {
      try {
        const { Messages = [] } = await sqs.send(
          new ReceiveMessageCommand({
            QueueUrl: queueUrl,
            MaxNumberOfMessages: options.batchSize ?? 10,
            WaitTimeSeconds: 1,
            MessageSystemAttributeNames: ['ApproximateReceiveCount'],
          }),
          { abortSignal: aborter.signal },
        );
        if (Messages.length === 0) continue;
        const { batchItemFailures } = await handler({
          Records: Messages.map((message) => ({
            messageId: message.MessageId!,
            receiptHandle: message.ReceiptHandle!,
            body: message.Body!,
            attributes: {
              ApproximateReceiveCount: message.Attributes?.ApproximateReceiveCount ?? '1',
              ApproximateFirstReceiveTimestamp: '0',
              SenderId: 'local',
              SentTimestamp: '0',
            },
            messageAttributes: {},
            md5OfBody: message.MD5OfBody ?? '',
            eventSource: 'aws:sqs',
            eventSourceARN: queueUrl,
            awsRegion: 'us-east-1',
          })),
        });
        const failed = new Set(batchItemFailures.map((failure) => failure.itemIdentifier));
        const done = Messages.filter((message) => !failed.has(message.MessageId!));
        if (done.length > 0) {
          await sqs.send(
            new DeleteMessageBatchCommand({
              QueueUrl: queueUrl,
              Entries: done.map((message, i) => ({
                Id: String(i),
                ReceiptHandle: message.ReceiptHandle!,
              })),
            }),
          );
        }
        if (options.retryAfterSeconds !== undefined) {
          const again = Messages.filter((message) => failed.has(message.MessageId!));
          for (const message of again) {
            await sqs.send(
              new ChangeMessageVisibilityCommand({
                QueueUrl: queueUrl,
                ReceiptHandle: message.ReceiptHandle!,
                VisibilityTimeout: options.retryAfterSeconds,
              }),
            );
          }
        }
      } catch (error) {
        // A crashed invocation: the messages come back when their visibility timeout ends.
        if (!aborter.signal.aborted) {
          console.error(`[queue] ${String(error)}`);
          await sleep(200);
        }
      }
    }
  };
  const running = Array.from({ length: options.workers ?? 4 }, worker);
  return {
    stop: async () => {
      aborter.abort();
      await Promise.all(running);
      sqs.destroy();
    },
  };
}

/** Does what Lambda's DynamoDB Streams source does: read in order and never skip a failed record. */
export function pollStream(
  streamArn: string,
  handler: (event: DynamoDBStreamEvent) => Promise<DynamoDBBatchResponse>,
): Runner {
  const streams = new DynamoDBStreamsClient({ endpoint: process.env.DYNAMODB_ENDPOINT });
  let stopped = false;

  const readShard = async (shardId: string) => {
    let after: string | undefined;
    const iterator = async () => {
      const { ShardIterator } = await streams.send(
        new GetShardIteratorCommand({
          StreamArn: streamArn,
          ShardId: shardId,
          ShardIteratorType: after ? 'AFTER_SEQUENCE_NUMBER' : 'TRIM_HORIZON',
          SequenceNumber: after,
        }),
      );
      return ShardIterator;
    };
    let next = await iterator();
    while (!stopped && next) {
      try {
        const { Records = [], NextShardIterator } = await streams.send(
          new GetRecordsCommand({ ShardIterator: next, Limit: 100 }),
        );
        if (Records.length === 0) {
          next = NextShardIterator;
          await sleep(50);
          continue;
        }
        const { batchItemFailures } = await handler({ Records } as unknown as DynamoDBStreamEvent);
        const failed = batchItemFailures[0]?.itemIdentifier;
        if (!failed) {
          after = Records.at(-1)!.dynamodb!.SequenceNumber;
          next = NextShardIterator;
          continue;
        }
        const index = Records.findIndex((r) => r.dynamodb!.SequenceNumber === failed);
        if (index > 0) after = Records[index - 1]!.dynamodb!.SequenceNumber;
        await sleep(100);
        next = await iterator();
      } catch (error) {
        if (stopped) return;
        console.error(`[stream] ${String(error)}`);
        await sleep(200);
        next = await iterator();
      }
    }
  };

  const main = async () => {
    const seen = new Map<string, Promise<void>>();
    while (!stopped) {
      const { StreamDescription } = await streams.send(
        new DescribeStreamCommand({ StreamArn: streamArn }),
      );
      for (const { ShardId } of StreamDescription?.Shards ?? []) {
        if (ShardId && !seen.has(ShardId)) seen.set(ShardId, readShard(ShardId));
      }
      await sleep(500);
    }
    await Promise.all(seen.values());
  };
  const running = main();
  return {
    stop: async () => {
      stopped = true;
      await running;
      streams.destroy();
    },
  };
}

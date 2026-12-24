import {
  CreateTableCommand,
  DeleteTableCommand,
  DescribeTableCommand,
  DynamoDBClient,
  ResourceInUseException,
} from '@aws-sdk/client-dynamodb';
import { CreateQueueCommand, SQSClient } from '@aws-sdk/client-sqs';
import { tableDefinition } from '@ross-hooks/core';

export interface LocalResources {
  tableName: string;
  streamArn: string;
  deliveriesUrl: string;
  diagnosesUrl: string;
  deadLettersUrl: string;
  destroy(): Promise<void>;
}

/** The emulators accept any credentials, but the SDK refuses to start without some. */
export function useLocalAws(): void {
  process.env.AWS_REGION ??= 'us-east-1';
  process.env.AWS_ACCESS_KEY_ID ??= 'local';
  process.env.AWS_SECRET_ACCESS_KEY ??= 'local';
  process.env.DYNAMODB_ENDPOINT ??= 'http://127.0.0.1:18000';
  process.env.SQS_ENDPOINT ??= 'http://127.0.0.1:19324';
}

/** Mirrors what the CDK stack creates. */
export async function createLocalResources(
  name: string,
  options: { visibilityTimeoutSeconds?: number } = {},
): Promise<LocalResources> {
  const db = new DynamoDBClient({ endpoint: process.env.DYNAMODB_ENDPOINT });
  const sqs = new SQSClient({ endpoint: process.env.SQS_ENDPOINT });
  try {
    await db.send(new CreateTableCommand(tableDefinition(name)));
  } catch (error) {
    if (!(error instanceof ResourceInUseException)) throw error;
  }
  const { Table } = await db.send(new DescribeTableCommand({ TableName: name }));

  const queue = async (suffix: string, attributes: Record<string, string> = {}) => {
    const { QueueUrl } = await sqs.send(
      new CreateQueueCommand({ QueueName: `${name}-${suffix}`, Attributes: attributes }),
    );
    return QueueUrl!;
  };
  const deadLettersUrl = await queue('dead-letters');
  const attributes = {
    VisibilityTimeout: String(options.visibilityTimeoutSeconds ?? 60),
    RedrivePolicy: JSON.stringify({
      deadLetterTargetArn: `arn:aws:sqs:elasticmq:000000000000:${name}-dead-letters`,
      maxReceiveCount: 5,
    }),
  };
  return {
    tableName: name,
    streamArn: Table!.LatestStreamArn!,
    deliveriesUrl: await queue('deliveries', attributes),
    diagnosesUrl: await queue('diagnoses', attributes),
    deadLettersUrl,
    destroy: async () => {
      await db.send(new DeleteTableCommand({ TableName: name }));
      db.destroy();
      sqs.destroy();
    },
  };
}

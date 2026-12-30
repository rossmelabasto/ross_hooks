import { SendMessageBatchCommand, type SQSClient } from '@aws-sdk/client-sqs';

const MAX_DELAY_SECONDS = 900;

export const delaySecondsUntil = (notBefore: number, now = Date.now()): number =>
  Math.min(MAX_DELAY_SECONDS, Math.max(0, Math.ceil((notBefore - now) / 1000)));

export interface Outgoing {
  body: unknown;
  delaySeconds?: number;
  /** The app the message belongs to. SQS uses it to keep a busy app from delaying the others. */
  groupId?: string;
}

export interface Queue {
  send(messages: Outgoing[]): Promise<void>;
}

export class SqsQueue implements Queue {
  private readonly client: SQSClient;
  private readonly url: string;

  constructor(client: SQSClient, url: string) {
    this.client = client;
    this.url = url;
  }

  async send(messages: Outgoing[]): Promise<void> {
    for (let i = 0; i < messages.length; i += 10) {
      const { Failed = [] } = await this.client.send(
        new SendMessageBatchCommand({
          QueueUrl: this.url,
          Entries: messages.slice(i, i + 10).map((message, index) => ({
            Id: String(index),
            MessageBody: JSON.stringify(message.body),
            DelaySeconds: message.delaySeconds ?? 0,
            MessageGroupId: message.groupId,
          })),
        }),
      );
      // A batch can succeed as a request and still reject some entries.
      if (Failed.length > 0) throw new Error(`SQS rejected ${Failed.length} messages`);
    }
  }
}

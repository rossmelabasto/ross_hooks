# Events to Kafka

Copies every event that ross_hooks accepts to a Kafka topic, and keeps the current state of each order from there. ross_hooks does not need it: webhooks still go through SQS. It is for consumers that want to read the whole history, at their own pace, as many times as they like. [Kafka vs SQS](../../docs/kafka-vs-sqs.md) says when that is worth it.

```bash
pnpm kafka         # starts Redpanda, PostgreSQL and the emulators, and runs a demo
pnpm kafka:test
pnpm kafka:bench   # the numbers of the comparison
pnpm kafka:down && pnpm emulators:down
```

```mermaid
flowchart LR
  api[API] --> table[(DynamoDB)]
  table -->|stream| dispatcher[Dispatcher] --> sqs[[SQS]]
  table -->|same stream| sink[sink.ts] --> topic[[Topic, by order]]
  topic --> consumer[consumer.ts] -->|result + offset| pg[(PostgreSQL)]
```

- **No second write.** The API still writes only to its table. The producer is another reader of the table's stream, so a crash cannot save an event and forget to send it. The core of ross_hooks did not change.
- **The offset is saved with the result**, in one PostgreSQL transaction. A consumer killed in the middle leaves both or neither. One that lost its partition without knowing finds a later offset and skips its records.
- **Event ids stop the other kind of repeat.** When the producer repeats a batch, the same event is in the topic twice with different offsets.
- **What cannot be read is set aside** in `dead_letters`, in the same transaction, and the partition goes on. `redrive` tries those records again.
- **Schemas** in [`schemas`](schemas) are checked by the registry: version 2 adds an optional field and gets in, version 3 changes the type of `amount` and is refused. If someone publishes it anyway, the old consumer sets it aside and a newer one recovers it. ross_hooks itself does not check schemas.

## Limits

- It has only run locally. On AWS, `sink.ts` would be a Lambda function reading the stream, and AWS advises at most two readers per shard: this would be the second and last.
- The order inside a key is the order in which the sink writes. DynamoDB only promises order per item, and every event is its own item, so on AWS two events of one order could be sent in reverse. The consumer compares event ids for that reason. Two events created in the same millisecond by different Lambda instances have no real order.
- If Kafka is down for longer than the stream keeps its records, 24 hours, the topic misses events that the table still has. Nothing copies them again yet.
- `applied_events` grows forever. A real one would delete ids older than the longest possible repeat.

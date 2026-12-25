# Kafka vs SQS for this workload

**ross_hooks should keep delivering webhooks with SQS.** Each delivery has one reader, waits for its own time and has to fail alone. That is what a queue does and what a log makes hard. Kafka is worth adding next to it when several consumers need the whole history of events, and [`examples/kafka`](../examples/kafka) shows how to do that without a second write path.

## What was measured

`pnpm kafka:bench`, on December 24, 2026, on a laptop with a Core Ultra 7 255HX shared with other work. Kafka is one Redpanda 26.3 broker with one core, 512 MB and `fsync` turned off, no replicas. SQS is ElasticMQ, an emulator. So these numbers show **how each one behaves, not how fast it is**, and say nothing about the speed of AWS.

| Question                                                                                            | Kafka                                                                                                                                                   | SQS                                                                                                   |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 2,000 events of 10 keys, 4 workers: how many were handled after a newer one of their key?           | 0                                                                                                                                                       | 389 standard, 0 FIFO                                                                                  |
| One event always fails and nobody sets it aside: how many others are still waiting after 5 seconds? | 599: all the rest of its partition, which had 600                                                                                                       | 0                                                                                                     |
| A worker dies without saying goodbye: what stops?                                                   | Its partitions, for the whole session timeout: 7.0 s with a timeout of 6 s, 46 s with the default of 45 s. The others never stopped for more than 0.6 s | Only the messages it was holding, until their visibility timeout ends (not measured, it is a setting) |
| A worker leaves in order: what stops?                                                               | Its partitions, for 0.8 s                                                                                                                               | Nothing, by design (not measured)                                                                     |
| Reading 20,000 old events again, with one consumer that writes to PostgreSQL                        | 6.4 s                                                                                                                                                   | Not possible: a message that was processed is deleted                                                 |
| From publishing to being received, at 5 events per second                                           | 46 ms median, 74 ms p95                                                                                                                                 | 60 ms median, 93 ms p95, including the signed request to the receiver                                 |

Each number is one run. The stalls are the longest time without progress in a partition, looking every 20 ms, with 3 consumers, 6 partitions and a steady flow of events.

## What it means here

**Order.** Kafka keeps the order in which it is written, per key. That does not give ross_hooks ordered events by itself: DynamoDB Streams [only promises order per item](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Streams.html), and each event is its own item, so on AWS two events of one order can reach the producer in reverse. DynamoDB Local does not show this. The example compares event ids in the consumer. And a webhook that is retried in an hour cannot hold back the next ones, so deliveries would lose the order anyway.

**Waiting.** Retries wait between 5 seconds and 6 hours, each delivery its own time. SQS delays each message up to 15 minutes, and longer waits go round again. Kafka has no delay per record: it needs one topic for each wait, or a consumer that pauses partitions. SQS FIFO [does not have it either](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-message-timers.html).

**Failing alone.** Receivers fail all the time, that is the normal case here. In SQS a message that fails does not touch the rest. In Kafka the consumer has to set it aside before going on, or its partition stops. The example does it for records it cannot read.

**Repeats.** Both deliver at least once. The Kafka consumer reaches one effect per event because it saves the offset and the result in one PostgreSQL transaction. The same idea already protects deliveries, with `seq` and a lease in DynamoDB.

**Knowing how far behind you are.** Kafka gives an exact count per partition: last offset minus saved offset. SQS gives an approximate count and the age of the oldest message, which is what the alarms of ross_hooks use.

**History.** This is the real reason to add Kafka. A new consumer reads everything again without asking anyone, and a wrong result is fixed by building it again. ross_hooks can only send again what is in its table, for 30 days, one delivery at a time.

## What it costs

List prices for `us-east-2`, from the [AWS price list](https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonMSK/current/us-east-2/index.json) published in December 2026, with 730 hours a month:

```
SQS, 1 million deliveries     3 requests each, 1 million free     2,000,000 x 0.40 / 1M  =   0.80 USD
MSK Serverless, doing nothing 0.75 an hour + 6 partitions x 0.0015                       = 554.07 USD
MSK, 2 x kafka.t3.small       2 x 0.0456 an hour, without storage                        =  66.58 USD
```

The SQS line counts one send, one receive and one delete per delivery, without batches, which would lower it. Lambda also polls the queues while they are empty: see [deploy](deploy.md#what-it-costs).

The bigger cost is the work. SQS has nothing to install or size. With Kafka someone chooses the number of partitions, which is hard to change later because keys move to other partitions, plus the retention, the replicas, the session timeout and the upgrades. The example also needed a database for offsets, a schema registry and its own dead letters.

## When the answer would change

- Three or more teams or services want the same events, each at its own pace.
- Results have to be built again from history: search, reports, fraud rules.
- The volume is high and constant, so that a cluster that is always on costs less than paying per request.

A single new consumer is not enough reason. DynamoDB Streams accepts a second reader without any of this, though not a third: AWS advises [at most two per shard](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Streams.html). At that point, sending events to one topic, or to EventBridge or Kinesis, starts to make sense.

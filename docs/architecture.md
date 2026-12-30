# Architecture

ross_hooks receives events from an app and delivers them as signed webhooks. It retries failures, never loses an accepted event, and keeps what could not be delivered so it can be sent again.

```
client ──POST /v1/events──▶ api ──▶ DynamoDB ──stream──▶ dispatcher ──▶ SQS deliveries ──▶ deliver ──▶ receiver
                                       ▲                     │                                │
                                       └─────────────────────┼────── result, next attempt ────┘
                                                             └──▶ SQS diagnoses ──▶ diagnose (Python)
```

| Function   | Code                                          | Trigger                                 | Environment                                                                                                                              |
| ---------- | --------------------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| api        | `packages/functions/src/lambda/api.ts`        | API Gateway HTTP API, `$default` route  | `TABLE_NAME`                                                                                                                             |
| dispatcher | `packages/functions/src/lambda/dispatcher.ts` | DynamoDB stream, partial batch failures | `TABLE_NAME`, `DELIVERIES_QUEUE_URL`, `DIAGNOSES_QUEUE_URL`                                                                              |
| deliver    | `packages/functions/src/lambda/deliver.ts`    | SQS deliveries, partial batch failures  | `TABLE_NAME`, `DELIVERIES_QUEUE_URL`, optional `RETRY_SCHEDULE_SECONDS`, `DELIVERY_TIMEOUT_MS` (10000), `LEASE_MS`, `DISABLE_AFTER` (10) |
| diagnose   | `services/diagnose` (Python)                  | SQS diagnoses, partial batch failures   | `TABLE_NAME`, `LLM_*`                                                                                                                    |

`ALLOW_PRIVATE_TARGETS=true` is for local development only. It must never be set in AWS.

## Rules that must hold

1. **The table is the only source of truth.** The API and the workers write only to DynamoDB. The stream turns those writes into queue messages (transactional outbox), so there is no gap where an event is saved but not queued. The one exception is a message that arrives early: it is put back with the remaining delay, because SQS waits 15 minutes at most.
2. **Every step can run twice.** The stream and SQS both deliver at least once. Fan-out writes are conditional, and each queue message carries the `seq` of the delivery: an old `seq` is dropped.
3. **One sender at a time.** A worker claims a delivery with a lease and a random token. If it dies, the lease expires and another takes over; if it was only slow, its token no longer matches and its result is discarded.
4. **Delivery is at least once.** A worker can die after the receiver answered and before saving it. Receivers must discard repeats using `webhook-id`, which never changes between retries.

Two more things follow from the first rule:

- **Recovery only needs the table.** Every hour `Reconcile` goes through the events of the last 24 hours of every app. It fans out the events that never were, and schedules again the deliveries that are an hour late or whose lease ended an hour ago. The new `seq` makes the lost message stale if it ever shows up. It waits an hour because restarting work that is only late would add messages to a queue that is already behind. Each run reads every one of those events, so its cost grows with traffic: with much more of it, an index of pending deliveries would be better.
- **Fairness comes from the queue.** Messages carry the app as `MessageGroupId`. In a standard queue that does not order anything: SQS uses it to notice that one app has most of the messages in process and to hand out those of the others first. ElasticMQ accepts the field but does not do this, so the tests check that every message carries its app, not the effect.

## Heartbeats

A beat saves when the next one is due. Every 5 minutes `Heartbeats` asks an index, sorted by due time, for the ones that are late, so it reads nothing while all is well. It publishes `heartbeat.missed` as any other event and then takes the job out of the index. The event goes first, with an idempotency key made of the name and the due time: dying in between repeats the call and never loses the warning.

The dashboard lists them in **Jobs**. The public demo has two: one is always on time and the other skips a run now and then.

If AWS itself is down nobody checks. To watch the machine and not its jobs, use a service that runs somewhere else.

## Table

One table, `pk` + `sk`, two indexes with all attributes, a stream with new and old images, TTL on `expiresAt`.

| Item (`kind`) | pk             | sk                  | Indexes                                                       |
| ------------- | -------------- | ------------------- | ------------------------------------------------------------- |
| `app`         | `APP#<app>`    | `META`              | gsi1: `APPS`                                                  |
| `api_key`     | `KEY#<sha256>` | `META`              |                                                               |
| `endpoint`    | `APP#<app>`    | `EP#<endpoint>`     |                                                               |
| `idempotency` | `APP#<app>`    | `IDEM#<key>`        |                                                               |
| `stats`       | `APP#<app>`    | `STAT#<utc hour>`   |                                                               |
| `event`       | `EV#<event>`   | `META`              | gsi1: `APP#<app>#EV` / event id                               |
| `delivery`    | `EV#<event>`   | `DL#<endpoint>`     | gsi2, only when dead: `APP#<app>#DEAD` / `<event>#<endpoint>` |
| `heartbeat`   | `APP#<app>`    | `HB#<name>`         | gsi1, only when up: `HEARTBEATS` / due time                   |
| `attempt`     | `EV#<event>`   | `AT#<endpoint>#<n>` |                                                               |
| `diagnosis`   | `EV#<event>`   | `DX#<endpoint>`     |                                                               |

The types live in `packages/core/src/types.ts` and the keys in `packages/core/src/table.ts`.

## API

`Authorization: Bearer rhk_…` on everything except `/health`. Read-only keys get 403 on anything that is not a GET, and on signing secrets. Errors are `{ "error": { "code", "message", "details"? } }`.

| Route                                                                 | Answer                                                                                                         |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `GET /health`                                                         | `{ ok }`                                                                                                       |
| `GET /v1/me`                                                          | `{ app, access }`, where access is `full` or `read`                                                            |
| `POST /v1/events` `{ type, data }`, optional `idempotency-key` header | 202 `{ id, createdAt, duplicate }`, 200 when repeated, 409 when the key was used with other content            |
| `GET /v1/events?limit&cursor`                                         | `{ items, cursor? }`, newest first                                                                             |
| `GET /v1/events/:id`                                                  | `{ event, deliveries, attempts, diagnoses }`                                                                   |
| `POST /v1/events/:id/deliveries/:endpointId/replay`                   | 202 `{ delivery }`, 409 if it is not finished                                                                  |
| `GET /v1/deliveries/dead?limit&cursor`                                | `{ items, cursor? }`                                                                                           |
| `POST /v1/deliveries/dead/replay` `{ endpointId? }`                   | 202 `{ replayed, hasMore }`                                                                                    |
| `GET /v1/endpoints`                                                   | `{ items }`                                                                                                    |
| `POST /v1/endpoints` `{ url, description?, eventTypes? }`             | 201 `{ endpoint, secret }`                                                                                     |
| `GET`, `PATCH`, `DELETE /v1/endpoints/:id`                            | `{ endpoint }`, 204 on delete. PATCH takes `url`, `description`, `eventTypes`, `status` (`active` or `paused`) |
| `GET /v1/endpoints/:id/secret`                                        | `{ secret }`                                                                                                   |
| `POST /v1/endpoints/:id/rotate-secret`                                | `{ secret, previousExpiresAt }`; the old one keeps signing for 24 hours                                        |
| `POST /v1/endpoints/:id/test`                                         | 202 `{ id }`                                                                                                   |
| `POST /v1/heartbeats/:name` `{ everyMinutes, graceMinutes? }`         | `{ heartbeat }`. Creates it, or gives one more beat                                                            |
| `GET /v1/heartbeats`                                                  | `{ items }`                                                                                                    |
| `DELETE /v1/heartbeats/:name`                                         | 204                                                                                                            |
| `GET /v1/stats?hours` (1 to 168)                                      | `{ buckets }`, one per UTC hour, empty hours included                                                          |

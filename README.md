# ross_hooks

Reliable webhook delivery. Send it an event once; it signs it, delivers it to every endpoint that asked for it, retries when they fail, and keeps what could not be delivered so you can send it again.

Serverless on AWS (Lambda, DynamoDB Streams, SQS), in TypeScript, with a small Python service that explains failures and a Next.js dashboard. Everything also runs on a laptop, with no AWS account.

![Overview of the dashboard](docs/images/dashboard-overview.webp)

**[See it running](https://hooks.rossmel.com)**: a read-only demo with sample events, delivered and retried by the real system on AWS.

## Try it

You need Node 22 or newer, pnpm and Docker.

```bash
pnpm install
pnpm emulators     # DynamoDB Local and ElasticMQ
pnpm dev           # API on :14000 and a fake customer on :14100
pnpm demo          # in another terminal: traffic with successes and failures
```

For the dashboard, run `pnpm dashboard`, open http://127.0.0.1:14200 and sign in with the key saved in `.local/dev.json`. To see failures explained, also run `pnpm diagnose` (needs [uv](https://docs.astral.sh/uv/)).

Publishing an event is one request:

```bash
curl http://127.0.0.1:14000/v1/events \
  -H "authorization: Bearer $API_KEY" \
  -H "idempotency-key: invoice-42-paid" \
  -d '{ "type": "invoice.paid", "data": { "invoiceId": "42" } }'
```

## How it works

```mermaid
flowchart LR
  client([Your app]) -->|POST /v1/events| api[API]
  api --> table[(DynamoDB)]
  table -->|stream| dispatcher[Dispatcher]
  dispatcher --> q1[[Deliveries queue]]
  q1 --> deliver[Deliver]
  deliver -->|signed POST| receiver([Receivers])
  deliver -->|result, next attempt| table
  dispatcher -->|gave up| q2[[Diagnoses queue]]
  q2 --> diagnose[Diagnose, Python]
  diagnose --> table
```

- **An accepted event is not lost.** The API writes only to the table, and the table's stream fills the queue. There is no moment where an event is saved but its message is not (transactional outbox).
- **Repeats are harmless.** Streams and queues can deliver twice, so every step is conditional. Workers take a lease with a token before sending, and a worker that lost its lease cannot save its result.
- **Retries back off** from 5 seconds to 6 hours, with jitter, and respect `Retry-After`. Eight attempts take about nine hours.
- **A busy app does not hold back the others.** Every message carries its app, and SQS [fair queues](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-fair-queues.html) let the quiet ones through first.
- **Silence is also an event.** A job says `beat` each time it runs. If the next one is late, ross_hooks publishes `heartbeat.missed`: the failure that no failed job can report.
- **Lost work is found and restarted.** Every hour a function compares the table with what should have been sent, so nobody has to notice a stuck delivery.
- **Signatures follow [Standard Webhooks](https://www.standardwebhooks.com).** Secrets rotate with a 24 hour overlap.
- **Private addresses are blocked** when a URL is saved and again on the address actually used, which stops DNS rebinding.

Delivery is **at least once**: a worker can die after the receiver answered and before saving it. Receivers should discard a `webhook-id` they already processed. Order is not guaranteed.

[Architecture](docs/architecture.md) has the invariants, the table design and the API.

## Use it from your projects

- [`packages/client`](packages/client) publishes from Node in two lines, with safe retries, and checks signatures on the other side.
- [`packages/mcp`](packages/mcp) lets Claude answer "what failed today, and why?" and, if you allow it, send it again.
- [`actions/publish`](actions/publish/action.yml) publishes an event from any GitHub workflow.
- [`examples/systemd`](examples/systemd) reports the jobs of a Linux server: the ones that fail and the ones that never ran.
- [`examples/telegram-worker`](examples/telegram-worker) receives webhooks, checks the signature and sends a Telegram message.
- [`examples/payments-ledger`](examples/payments-ledger) books payments from webhooks in a double-entry ledger that stays correct with repeated, late and out-of-order events.
- [`examples/kafka`](examples/kafka) copies every event to a Kafka topic, for consumers that need the whole history. [Kafka vs SQS](docs/kafka-vs-sqs.md) explains, with measurements, why deliveries stay on SQS.

The two examples at the end run locally only. The GitHub action and the Telegram receiver run for real: my deploys publish here, and I get a message when one fails.

## Tests

```bash
pnpm test               # rules, signatures, address guard, dispatcher, infrastructure
pnpm test:integration   # the whole system against the emulators
```

The chaos test publishes 150 events to two endpoints while workers crash at four different points, every queue batch is processed twice at once, and receivers fail one time in five. All 300 deliveries must arrive. It was checked by breaking the lease and the outbox on purpose: it fails. The lease token is a race too rare for chaos, so it has its own test with a fake clock.

Measured locally on a Core Ultra 7 255HX, at 5 events per second: about 50 ms median and 75 ms p95 from publishing to the receiver getting it, the same in four runs of 100 events with freshly started emulators, on December 25, 2026 (`pnpm bench`).

On AWS, in `us-east-2`, a burst of 40 events published from a laptop took 617 ms median and 2.8 s p95 from being accepted to the first request to the receiver, cold starts included. That is one small run on December 24, 2026, not a capacity test.

## Deploy

`infra/` is a CDK app: least-privilege roles, dead-letter queues, alarms, a budget and deploys from GitHub Actions without stored keys. [docs/deploy.md](docs/deploy.md) goes from no AWS account to running, with expected costs.

## Known limits

- The hourly check restarts lost work of the last 24 hours. After an outage longer than that, older events have to be published again.
- Fairness between apps depends on SQS and does not limit anyone: an app has no quota of its own.
- A new AWS account runs 10 functions at the same time. In a busy moment the API can answer 503: publish with an `idempotency-key` and retry.
- Hourly statistics are approximate. The attempts are exact.
- There is no sign-up: apps are created with `pnpm admin create-app`. Read-only keys, for a public demo for instance, come from `pnpm admin create-read-key`.

Built by [Rossmel Abasto](https://portfolio.rossmel.com) with Claude Code. MIT license.

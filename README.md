# ross_hooks

Reliable webhook delivery. Send it an event once; it signs it, delivers it to every endpoint that asked for it, retries when they fail, and keeps what could not be delivered so you can send it again.

Serverless on AWS (Lambda, DynamoDB Streams, SQS), in TypeScript, with a small Python service that explains failures and a Next.js dashboard. Everything also runs on a laptop, with no AWS account.

![Overview of the dashboard](docs/images/dashboard-overview.webp)

> **Status:** complete and tested locally. Not deployed to AWS yet.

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
- **Signatures follow [Standard Webhooks](https://www.standardwebhooks.com).** Secrets rotate with a 24 hour overlap.
- **Private addresses are blocked** when a URL is saved and again on the address actually used, which stops DNS rebinding.

Delivery is **at least once**: a worker can die after the receiver answered and before saving it. Receivers should discard a `webhook-id` they already processed. Order is not guaranteed.

[Architecture](docs/architecture.md) has the invariants, the table design and the API.

## Tests

```bash
pnpm test               # rules, signatures, address guard, dispatcher, infrastructure
pnpm test:integration   # the whole system against the emulators
```

The chaos test publishes 150 events to two endpoints while workers crash at four different points, every queue batch is processed twice at once, and receivers fail one time in five. All 300 deliveries must arrive. It was checked by breaking the lease and the outbox on purpose: it fails. The lease token is a race too rare for chaos, so it has its own test with a fake clock.

Measured locally on a Core Ultra 7 255HX, at 5 events per second: 249 ms median and 329 ms p95 from publishing to the receiver getting it (`pnpm bench`). The emulator is the limit there, so this says nothing about capacity on AWS.

## Deploy

`infra/` is a CDK app: least-privilege roles, dead-letter queues, alarms, a budget and deploys from GitHub Actions without stored keys. [docs/deploy.md](docs/deploy.md) goes from no AWS account to running, with expected costs.

## Known limits

- All apps share one queue, so a very busy one can delay the others.
- Deliveries stuck after a long outage are restarted with `pnpm admin reconcile`, by hand.
- Hourly statistics are approximate. The attempts are exact.
- There is no sign-up: apps are created with `pnpm admin create-app`. Read-only keys, for a public demo for instance, come from `pnpm admin create-read-key`.

Built by [Rossmel Abasto](https://portfolio.rossmel.com) with Claude Code. [Guía de estudio en español](docs/es/guia-de-estudio.md). MIT license.

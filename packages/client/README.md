# ross-hooks

Publish events to [ross_hooks](https://github.com/rossmelabasto/ross_hooks) and check the webhooks it sends. For Node 22 or newer, without dependencies.

```ts
import { RossHooks } from 'ross-hooks';

const hooks = new RossHooks({
  url: process.env.ROSS_HOOKS_URL!,
  apiKey: process.env.ROSS_HOOKS_KEY!,
});
await hooks.publish('invoice.paid', { invoiceId: '42' });
```

`publish` tries again when the API is busy or does not answer. All the attempts carry the same idempotency key, so the event is created once. To also cover a restart of your own process, give it a key that you can repeat:

```ts
await hooks.publish('invoice.paid', { invoiceId: '42' }, { idempotencyKey: 'invoice-42-paid' });
```

## Receive webhooks

Check the signature against the body exactly as it arrived, before parsing it:

```ts
import { verifyWebhook } from 'ross-hooks';

const { id } = verifyWebhook(process.env.WEBHOOK_SECRET!, request.headers, rawBody); // throws SignatureError
```

A webhook can arrive twice. Remember the `id` and skip the ones you already processed.

## The rest

| Method                                                        | What it does                                                |
| ------------------------------------------------------------- | ----------------------------------------------------------- |
| `listEvents({ limit, cursor })`, `getEvent(id)`               | Events, and everything that happened to one                 |
| `listFailed({ limit, cursor })`                               | Deliveries that ran out of attempts                         |
| `replay(eventId, endpointId)`, `replayFailed({ endpointId })` | Send them again. These are never retried on their own       |
| `listEndpoints()`, `stats(hours)`, `me()`                     | Receivers, hourly numbers, and which app the key belongs to |

Errors are `RossHooksError`, with the `code` and `status` of the API, or `unreachable` when there was no answer.

# Payments ledger

A receiver for webhooks that move money. It books payments, refunds, disputes and payouts from Stripe, or from ross_hooks, in a double-entry ledger in PostgreSQL.

```bash
pnpm payments        # starts PostgreSQL and runs a demo: no Stripe account needed
pnpm emulators && pnpm payments:test
pnpm payments:down
```

The demo sends every webhook twice, at once and in reverse order, and loses one on purpose. The reconciliation finds it.

## Why it stays correct

- **It books movements, not states.** Stripe creates a balance transaction when money moves, and its id is the key here. Each event adds the movements it knows about and none depends on another, so the order does not matter. Whether a payment is paid, refunded or disputed is a view over its entries.
- **Repeats change nothing**, at two levels: the same event, and two different events about the same money. `refund.updated` and `refund.failed` often are.
- **One database transaction per webhook, and 200 only after it commits.** A crash leaves nothing or everything, and the provider sends again whatever did not get a 200.
- **PostgreSQL enforces the rules**, not only the code: every transaction adds up to zero, nothing can be updated or deleted, and a closed transaction takes no more entries. Whoever owns the tables can still remove the triggers, so in production the app should connect with a role that does not own them.
- **Amounts are integers** in the smallest unit of the currency, and one transaction has one currency.

## Reconciliation

Webhooks can be lost: Stripe stops trying after three days. This compares the ledger with Stripe's own list, movement by movement, and exits with 1 if they differ:

```bash
STRIPE_API_KEY=... pnpm tsx examples/payments-ledger/src/cli.ts reconcile --book-fees
```

Webhooks do not say what Stripe charged for a payment. The list does, so `--book-fees` books the fees from there. Any other difference is only reported, for a person to look at.

A payment that has just happened can appear as `not_in_ledger` until its webhook arrives.

## Tests

The main one invents payment histories and sends their webhooks shuffled, repeated and several at a time, while connections to the database die before a statement or right after a commit. In 100 histories, the books must match what happened and what Stripe's list says. Another puts the receiver behind the real ross_hooks, with every batch repeated and one answer in three lost.

## Limits

- It has never received a webhook from Stripe itself. Events are shaped like API version 2026-12-16, the signature is checked with Stripe's library, and the tests sign following their docs.
- A charge in a currency other than the account's is reported as `different`: its webhook has the amount the customer paid, not the converted one.
- Movements that these webhooks do not describe, such as top-ups or Stripe invoices, are reported as `not_in_ledger`.
- Events are recorded while Stripe waits. It is a few inserts, but a big shop would put a queue in front, which is what ross_hooks is.

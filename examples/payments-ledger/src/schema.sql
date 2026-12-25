create table accounts (
  name text primary key,
  description text not null
);
insert into accounts values
  ('provider_balance', 'Money the payment provider holds for us'),
  ('bank', 'Money paid out to our bank'),
  ('sales', 'Payments from customers'),
  ('refunds', 'Payments given back'),
  ('disputes', 'Payments taken back by a bank'),
  ('fees', 'What the provider charges');

create table webhook_events (
  provider text not null,
  event_id text not null,
  type text not null,
  received_at timestamptz not null default now(),
  primary key (provider, event_id)
);

create table transactions (
  transaction_id bigint primary key generated always as identity,
  provider text not null,
  -- The provider's own id for this movement of money, so the same movement cannot be booked twice.
  movement_id text not null,
  payment_id text,
  currency text not null check (currency ~ '^[a-z]{3}$'),
  -- Null when it was booked by the reconciliation.
  event_id text,
  booked_at timestamptz not null default now(),
  written_by xid8 not null default pg_current_xact_id(),
  unique (provider, movement_id),
  foreign key (provider, event_id) references webhook_events
);

-- Positive amounts are debits and negative ones are credits, in the smallest unit of the currency.
create table entries (
  transaction_id bigint not null references transactions,
  account text not null references accounts,
  amount bigint not null check (amount <> 0),
  primary key (transaction_id, account)
);

create function check_transaction() returns trigger language plpgsql as $$
declare
  total numeric := (select sum(amount) from entries where transaction_id = new.transaction_id);
begin
  if total is distinct from 0 then
    raise exception 'transaction % does not balance: %', new.transaction_id, coalesce(total::text, 'no entries');
  end if;
  -- Two more entries that add up to zero would pass the check above and still rewrite history.
  if not exists (
    select from transactions
    where transaction_id = new.transaction_id and written_by = pg_current_xact_id()
  ) then
    raise exception 'transaction % is closed', new.transaction_id;
  end if;
  return null;
end $$;

-- Deferred: a transaction can only balance once all its entries are in, so this runs at commit.
create constraint trigger balanced after insert on transactions
  deferrable initially deferred for each row execute function check_transaction();
create constraint trigger balanced after insert on entries
  deferrable initially deferred for each row execute function check_transaction();

create function refuse_change() returns trigger language plpgsql as $$
begin
  raise exception '% is append-only: correct a mistake with a new transaction', tg_table_name;
end $$;

create trigger append_only before update or delete or truncate on webhook_events
  for each statement execute function refuse_change();
create trigger append_only before update or delete or truncate on transactions
  for each statement execute function refuse_change();
create trigger append_only before update or delete or truncate on entries
  for each statement execute function refuse_change();

create view balances as
  select provider, currency, account, sum(amount) as amount
  from entries join transactions using (transaction_id)
  group by provider, currency, account;

-- The state of a payment is never stored: it is always what its entries add up to.
create view payments as
  with totals as (
    select provider, payment_id, currency,
      coalesce(-sum(amount) filter (where account = 'sales'), 0) as charged,
      coalesce(sum(amount) filter (where account = 'refunds'), 0) as refunded,
      coalesce(sum(amount) filter (where account = 'disputes'), 0) as disputed
    from entries join transactions using (transaction_id)
    where payment_id is not null
    group by provider, payment_id, currency
  )
  select *, case
    when charged = 0 and refunded + disputed > 0 then 'waiting_for_charge'
    when refunded + disputed > charged then 'over_refunded'
    when disputed > 0 then 'disputed'
    when charged = 0 then 'reversed'
    when refunded = 0 then 'paid'
    when refunded < charged then 'partially_refunded'
    else 'refunded'
  end as status
  from totals;

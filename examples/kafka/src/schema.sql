-- The result: the current state of every order.
create table if not exists orders (
  order_id text primary key,
  status text not null,
  amount bigint not null,
  currency text not null,
  events int not null default 1,
  -- "C" compares bytes, which is how these ids sort by date.
  last_event_id text collate "C" not null
);

-- Where to continue in each partition. It lives here, and not only in Kafka, so that it changes in
-- the same transaction as the result.
create table if not exists progress (
  topic text not null,
  partition int not null,
  next_offset bigint not null default 0,
  primary key (topic, partition)
);

create table if not exists applied_events (event_id text primary key);

create table if not exists dead_letters (
  topic text not null,
  partition int not null,
  record_offset bigint not null,
  value bytea not null,
  reason text not null,
  primary key (topic, partition, record_offset)
);

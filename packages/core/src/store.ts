import {
  ConditionalCheckFailedException,
  TransactionCanceledException,
} from '@aws-sdk/client-dynamodb';
import {
  DeleteCommand,
  type DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { generateSecret } from '@ross-hooks/signature';
import { newApiKey, newId, sha256 } from './ids.ts';
import type { NextStep } from './retry.ts';
import { IDEMPOTENCY_SECONDS, keys, RETENTION_SECONDS } from './table.ts';
import {
  type App,
  type Attempt,
  type Delivery,
  type Diagnosis,
  type Endpoint,
  type Heartbeat,
  type HookEvent,
  type KeyAccess,
  LATENCY_BUCKETS_MS,
  type StatsBucket,
} from './types.ts';

export interface Page<T> {
  items: T[];
  cursor?: string;
}

export type PublishResult =
  | { kind: 'created'; event: HookEvent }
  | { kind: 'duplicate'; event: HookEvent }
  | { kind: 'conflict' };

export type ClaimResult =
  | { kind: 'claimed'; delivery: Delivery }
  /** Another worker holds the lease: try again later. */
  | { kind: 'busy' }
  /** Already handled or rescheduled: drop the message. */
  | { kind: 'stale' };

export interface StatsDelta {
  events?: number;
  delivered?: number;
  dead?: number;
  attempts?: number;
  failedAttempts?: number;
  latency?: number[];
}

type Item = Record<string, unknown>;

const TABLE_KEYS = ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'gsi2pk', 'gsi2sk', 'expiresAt', 'kind'];

export function strip<T>(item: Item): T {
  return Object.fromEntries(Object.entries(item).filter(([k]) => !TABLE_KEYS.includes(k))) as T;
}

export const latencyBucket = (ms: number): number => {
  const index = LATENCY_BUCKETS_MS.findIndex((limit) => ms <= limit);
  return index === -1 ? LATENCY_BUCKETS_MS.length : index;
};

const epoch = (ms: number) => Math.floor(ms / 1000);
const iso = (ms: number) => new Date(ms).toISOString();
export const hourOf = (isoDate: string) => isoDate.slice(0, 13);

export class Store {
  private readonly db: DynamoDBDocumentClient;
  private readonly table: string;
  private readonly now: () => number;

  constructor(db: DynamoDBDocumentClient, table: string, now: () => number = Date.now) {
    this.db = db;
    this.table = table;
    this.now = now;
  }

  // Apps and keys

  async createApp(name: string): Promise<{ app: App; apiKey: string }> {
    const app: App = { id: newId('app'), name, createdAt: iso(this.now()) };
    const { apiKey, item } = this.newKey(app.id, 'full');
    await this.db.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: this.table,
              Item: {
                ...keys.app(app.id),
                gsi1pk: keys.apps,
                gsi1sk: app.id,
                kind: 'app',
                ...app,
              },
            },
          },
          { Put: { TableName: this.table, Item: item } },
        ],
      }),
    );
    return { app, apiKey };
  }

  listApps(limit: number, cursor?: string): Promise<Page<App>> {
    return this.page<App>('gsi1', keys.apps, limit, cursor);
  }

  /** Adds an app created before `listApps` existed to the list. Safe to repeat. */
  async indexApp(appId: string): Promise<boolean> {
    const updated = await this.conditional(() =>
      this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key: keys.app(appId),
          UpdateExpression: 'SET gsi1pk = :apps, gsi1sk = :id',
          ConditionExpression: 'attribute_exists(pk)',
          ExpressionAttributeValues: { ':apps': keys.apps, ':id': appId },
        }),
      ),
    );
    return updated !== undefined;
  }

  async createKey(appId: string, access: KeyAccess): Promise<string | undefined> {
    if (!(await this.get<App>(keys.app(appId)))) return undefined;
    const { apiKey, item } = this.newKey(appId, access);
    await this.db.send(new PutCommand({ TableName: this.table, Item: item }));
    return apiKey;
  }

  async authenticate(apiKey: string): Promise<{ app: App; access: KeyAccess } | undefined> {
    const key = await this.get<{ appId: string; access: KeyAccess }>(keys.apiKey(sha256(apiKey)));
    const app = key && (await this.get<App>(keys.app(key.appId)));
    return app && { app, access: key.access };
  }

  private newKey(appId: string, access: KeyAccess) {
    const apiKey = newApiKey();
    const createdAt = iso(this.now());
    const item = { ...keys.apiKey(sha256(apiKey)), kind: 'api_key', appId, access, createdAt };
    return { apiKey, item };
  }

  // Endpoints

  async createEndpoint(
    appId: string,
    input: Pick<Endpoint, 'url' | 'description' | 'eventTypes'>,
  ): Promise<Endpoint> {
    const at = iso(this.now());
    const endpoint: Endpoint = {
      id: newId('ep'),
      appId,
      ...input,
      secrets: [{ value: generateSecret(), createdAt: at }],
      status: 'active',
      consecutiveFailures: 0,
      createdAt: at,
      updatedAt: at,
    };
    await this.db.send(
      new PutCommand({
        TableName: this.table,
        Item: { ...keys.endpoint(appId, endpoint.id), kind: 'endpoint', ...endpoint },
      }),
    );
    return endpoint;
  }

  getEndpoint(appId: string, id: string): Promise<Endpoint | undefined> {
    return this.get<Endpoint>(keys.endpoint(appId, id));
  }

  async listEndpoints(appId: string): Promise<Endpoint[]> {
    const items: Endpoint[] = [];
    let start: Item | undefined;
    do {
      const page = await this.db.send(
        new QueryCommand({
          TableName: this.table,
          ConsistentRead: true,
          KeyConditionExpression: 'pk = :pk AND begins_with(sk, :sk)',
          ExpressionAttributeValues: { ':pk': `APP#${appId}`, ':sk': 'EP#' },
          ExclusiveStartKey: start,
        }),
      );
      items.push(...(page.Items ?? []).map((item) => strip<Endpoint>(item)));
      start = page.LastEvaluatedKey;
    } while (start);
    return items;
  }

  async updateEndpoint(
    appId: string,
    id: string,
    patch: Partial<Pick<Endpoint, 'url' | 'description' | 'eventTypes' | 'status' | 'secrets'>>,
  ): Promise<Endpoint | undefined> {
    const set: Item = { ...patch, updatedAt: iso(this.now()) };
    const names = Object.keys(set).filter((name) => set[name] !== undefined);
    // Turning an endpoint back on gives it a clean slate.
    const revive = patch.status === 'active';
    const expression =
      `SET ${names.map((name) => `#${name} = :${name}`).join(', ')}` +
      (revive ? ', consecutiveFailures = :zero REMOVE disabledReason' : '');
    return this.conditional(async () => {
      const { Attributes } = await this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key: keys.endpoint(appId, id),
          UpdateExpression: expression,
          ConditionExpression: 'attribute_exists(pk)',
          ExpressionAttributeNames: Object.fromEntries(names.map((name) => [`#${name}`, name])),
          ExpressionAttributeValues: {
            ...Object.fromEntries(names.map((name) => [`:${name}`, set[name]])),
            ...(revive ? { ':zero': 0 } : {}),
          },
          ReturnValues: 'ALL_NEW',
        }),
      );
      return strip<Endpoint>(Attributes!);
    });
  }

  async deleteEndpoint(appId: string, id: string): Promise<boolean> {
    const { Attributes } = await this.db.send(
      new DeleteCommand({
        TableName: this.table,
        Key: keys.endpoint(appId, id),
        ReturnValues: 'ALL_OLD',
      }),
    );
    return Attributes !== undefined;
  }

  async recordEndpointSuccess(endpoint: Endpoint): Promise<void> {
    if (endpoint.consecutiveFailures === 0) return;
    await this.conditional(() =>
      this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key: keys.endpoint(endpoint.appId, endpoint.id),
          UpdateExpression: 'SET consecutiveFailures = :zero',
          ConditionExpression: 'attribute_exists(pk)',
          ExpressionAttributeValues: { ':zero': 0 },
        }),
      ),
    );
  }

  /** Returns true when this failure is the one that disables the endpoint. */
  async recordEndpointFailure(
    endpoint: Endpoint,
    disableAfter: number,
    disableNow?: string,
  ): Promise<boolean> {
    const updated = await this.conditional(() =>
      this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key: keys.endpoint(endpoint.appId, endpoint.id),
          UpdateExpression: 'ADD consecutiveFailures :one',
          ConditionExpression: 'attribute_exists(pk)',
          ExpressionAttributeValues: { ':one': 1 },
          ReturnValues: 'ALL_NEW',
        }),
      ),
    );
    const failures = (updated?.Attributes?.consecutiveFailures as number | undefined) ?? 0;
    const reason =
      disableNow ??
      (failures >= disableAfter ? `${failures} deliveries failed in a row` : undefined);
    if (!updated || !reason) return false;
    const disabled = await this.conditional(() =>
      this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key: keys.endpoint(endpoint.appId, endpoint.id),
          UpdateExpression: 'SET #status = :disabled, disabledReason = :reason, updatedAt = :at',
          ConditionExpression: '#status = :active',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':disabled': 'disabled',
            ':active': 'active',
            ':reason': reason,
            ':at': iso(this.now()),
          },
        }),
      ),
    );
    return disabled !== undefined;
  }

  // Events

  /**
   * Saves the event and its idempotency key together. Nothing is queued here: the table's
   * stream does that, so an accepted event can never be lost between the database and the queue.
   */
  async publish(
    appId: string,
    input: { type: string; data: unknown; idempotencyKey?: string; targetEndpointId?: string },
  ): Promise<PublishResult> {
    const nowMs = this.now();
    const id = newId('evt');
    const createdAt = iso(nowMs);
    const event: HookEvent = {
      id,
      appId,
      type: input.type,
      payload: JSON.stringify({ id, type: input.type, timestamp: createdAt, data: input.data }),
      createdAt,
      idempotencyKey: input.idempotencyKey,
      targetEndpointId: input.targetEndpointId,
    };
    const eventItem = {
      ...keys.event(id),
      kind: 'event',
      gsi1pk: keys.eventsByApp(appId),
      gsi1sk: id,
      expiresAt: epoch(nowMs) + RETENTION_SECONDS,
      ...event,
    };
    if (!input.idempotencyKey) {
      await this.db.send(new PutCommand({ TableName: this.table, Item: eventItem }));
      return { kind: 'created', event };
    }

    const fingerprint = sha256(JSON.stringify([input.type, input.data]));
    const idemKey = keys.idempotency(appId, input.idempotencyKey);
    try {
      await this.db.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.table,
                Item: {
                  ...idemKey,
                  kind: 'idempotency',
                  eventId: id,
                  fingerprint,
                  expiresAt: epoch(nowMs) + IDEMPOTENCY_SECONDS,
                },
                // TTL deletes late, so an expired key has to be ignored here too.
                ConditionExpression: 'attribute_not_exists(pk) OR expiresAt < :now',
                ExpressionAttributeValues: { ':now': epoch(nowMs) },
              },
            },
            { Put: { TableName: this.table, Item: eventItem } },
          ],
        }),
      );
      return { kind: 'created', event };
    } catch (error) {
      if (!(error instanceof TransactionCanceledException)) throw error;
      const reasons = error.CancellationReasons?.map((reason) => reason.Code) ?? [];
      const lostRace = reasons.some(
        (code) => code === 'ConditionalCheckFailed' || code === 'TransactionConflict',
      );
      if (!lostRace) throw error;
      const saved = await this.get<{ eventId: string; fingerprint: string }>(idemKey);
      if (!saved) throw error;
      if (saved.fingerprint !== fingerprint) return { kind: 'conflict' };
      const original = await this.get<HookEvent>(keys.event(saved.eventId));
      if (!original) throw error;
      return { kind: 'duplicate', event: original };
    }
  }

  getEvent(id: string): Promise<HookEvent | undefined> {
    return this.get<HookEvent>(keys.event(id));
  }

  async getEventDetail(
    appId: string,
    id: string,
  ): Promise<
    | { event: HookEvent; deliveries: Delivery[]; attempts: Attempt[]; diagnoses: Diagnosis[] }
    | undefined
  > {
    const items: Item[] = [];
    let start: Item | undefined;
    do {
      const page = await this.db.send(
        new QueryCommand({
          TableName: this.table,
          KeyConditionExpression: 'pk = :pk',
          ExpressionAttributeValues: { ':pk': `EV#${id}` },
          ExclusiveStartKey: start,
        }),
      );
      items.push(...(page.Items ?? []));
      start = page.LastEvaluatedKey;
    } while (start);
    const of = <T>(kind: string) => items.filter((i) => i.kind === kind).map((i) => strip<T>(i));
    const event = of<HookEvent>('event')[0];
    if (!event || event.appId !== appId) return undefined;
    const deliveries = of<Delivery>('delivery').map(publicDelivery);
    // A diagnosis explains a failure: once the delivery is replayed it no longer applies.
    const dead = new Set(deliveries.filter((d) => d.status === 'dead').map((d) => d.endpointId));
    return {
      event,
      deliveries,
      attempts: of<Attempt>('attempt'),
      diagnoses: of<Diagnosis>('diagnosis').filter((d) => dead.has(d.endpointId)),
    };
  }

  listEvents(appId: string, limit: number, cursor?: string): Promise<Page<HookEvent>> {
    return this.page<HookEvent>('gsi1', keys.eventsByApp(appId), limit, cursor);
  }

  // Deliveries

  /** Safe to repeat: the key is event + endpoint, so a second fan-out changes nothing. */
  async createDelivery(event: HookEvent, endpointId: string): Promise<boolean> {
    const at = iso(this.now());
    const delivery: Delivery = {
      appId: event.appId,
      eventId: event.id,
      endpointId,
      eventType: event.type,
      status: 'scheduled',
      seq: 1,
      attempts: 0,
      totalAttempts: 0,
      nextAttemptAt: at,
      createdAt: at,
      updatedAt: at,
    };
    const created = await this.conditional(() =>
      this.db.send(
        new PutCommand({
          TableName: this.table,
          Item: {
            ...keys.delivery(event.id, endpointId),
            kind: 'delivery',
            expiresAt: epoch(this.now()) + RETENTION_SECONDS,
            ...delivery,
          },
          ConditionExpression: 'attribute_not_exists(pk)',
        }),
      ),
    );
    return created !== undefined;
  }

  async setEndpointCount(eventId: string, count: number): Promise<void> {
    await this.db.send(
      new UpdateCommand({
        TableName: this.table,
        Key: keys.event(eventId),
        UpdateExpression: 'SET endpointCount = :count',
        ExpressionAttributeValues: { ':count': count },
      }),
    );
  }

  /** Only one worker at a time may send a delivery; the lease frees it if that worker dies. */
  async claim(
    ref: { eventId: string; endpointId: string; seq: number },
    leaseMs: number,
    leaseToken: string,
  ): Promise<ClaimResult> {
    const now = this.now();
    try {
      const { Attributes } = await this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key: keys.delivery(ref.eventId, ref.endpointId),
          UpdateExpression:
            'SET #status = :inFlight, leaseUntil = :until, leaseToken = :token, updatedAt = :at',
          ConditionExpression:
            'seq = :seq AND (#status = :scheduled OR (#status = :inFlight AND leaseUntil < :now))',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':seq': ref.seq,
            ':scheduled': 'scheduled',
            ':inFlight': 'in_flight',
            ':until': now + leaseMs,
            ':token': leaseToken,
            ':now': now,
            ':at': iso(now),
          },
          ReturnValues: 'ALL_NEW',
          ReturnValuesOnConditionCheckFailure: 'ALL_OLD',
        }),
      );
      return { kind: 'claimed', delivery: strip<Delivery>(Attributes!) };
    } catch (error) {
      if (!(error instanceof ConditionalCheckFailedException)) throw error;
      const current = await this.get<Delivery>(keys.delivery(ref.eventId, ref.endpointId));
      return current?.seq === ref.seq && current.status === 'in_flight'
        ? { kind: 'busy' }
        : { kind: 'stale' };
    }
  }

  /**
   * Saves the attempt and the new state of the delivery together. Returns false when the
   * lease was lost meanwhile: another worker owns the result now.
   */
  async finish(claimed: Delivery, attempt: Attempt, step: NextStep): Promise<boolean> {
    const now = this.now();
    const set: Item = {
      attempts: claimed.attempts + 1,
      totalAttempts: attempt.n,
      updatedAt: iso(now),
    };
    const remove = ['leaseUntil', 'leaseToken'];
    for (const [name, value] of Object.entries({
      lastStatusCode: attempt.statusCode,
      lastErrorKind: attempt.errorKind,
      lastError: attempt.errorMessage,
    })) {
      if (value === undefined) remove.push(name);
      else set[name] = value;
    }
    if (step.action === 'complete') set.status = 'delivered';
    if (step.action === 'retry') {
      set.status = 'scheduled';
      set.seq = claimed.seq + 1;
      set.nextAttemptAt = iso(now + step.delayMs);
    }
    if (step.action === 'give_up') {
      set.status = 'dead';
      set.gsi2pk = keys.deadByApp(claimed.appId);
      set.gsi2sk = `${claimed.eventId}#${claimed.endpointId}`;
    }
    const names = Object.keys(set);
    try {
      await this.db.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: this.table,
                Key: keys.delivery(claimed.eventId, claimed.endpointId),
                UpdateExpression:
                  `SET ${names.map((name) => `#${name} = :${name}`).join(', ')} ` +
                  `REMOVE ${remove.join(', ')}`,
                ConditionExpression: '#seq = :expectedSeq AND leaseToken = :expectedToken',
                ExpressionAttributeNames: {
                  ...Object.fromEntries(names.map((name) => [`#${name}`, name])),
                  '#seq': 'seq',
                },
                ExpressionAttributeValues: {
                  ...Object.fromEntries(names.map((name) => [`:${name}`, set[name]])),
                  ':expectedSeq': claimed.seq,
                  ':expectedToken': claimed.leaseToken,
                },
              },
            },
            {
              Put: {
                TableName: this.table,
                Item: {
                  ...keys.attempt(attempt.eventId, attempt.endpointId, attempt.n),
                  kind: 'attempt',
                  expiresAt: epoch(now) + RETENTION_SECONDS,
                  ...attempt,
                },
              },
            },
          ],
        }),
      );
      return true;
    } catch (error) {
      const lost =
        error instanceof TransactionCanceledException &&
        error.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed';
      if (lost) return false;
      throw error;
    }
  }

  /** Starts a fresh retry cycle. Works on finished deliveries only. */
  async replay(appId: string, eventId: string, endpointId: string): Promise<Delivery | undefined> {
    const at = iso(this.now());
    return this.conditional(async () => {
      const { Attributes } = await this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key: keys.delivery(eventId, endpointId),
          UpdateExpression:
            'SET #status = :scheduled, attempts = :zero, nextAttemptAt = :at, updatedAt = :at ' +
            'ADD seq :one REMOVE gsi2pk, gsi2sk',
          ConditionExpression: 'appId = :app AND #status IN (:dead, :delivered)',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':scheduled': 'scheduled',
            ':dead': 'dead',
            ':delivered': 'delivered',
            ':zero': 0,
            ':one': 1,
            ':at': at,
            ':app': appId,
          },
          ReturnValues: 'ALL_NEW',
        }),
      );
      return publicDelivery(strip<Delivery>(Attributes!));
    });
  }

  /** Bumps `seq`, so a late message for the old one does nothing. Keeps the attempts used so far. */
  async rescheduleStuck(delivery: Delivery, dueBeforeMs: number): Promise<boolean> {
    const at = iso(this.now());
    const updated = await this.conditional(() =>
      this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key: keys.delivery(delivery.eventId, delivery.endpointId),
          UpdateExpression:
            'SET #status = :scheduled, nextAttemptAt = :at, updatedAt = :at ' +
            'ADD seq :one REMOVE leaseUntil, leaseToken',
          ConditionExpression:
            'seq = :seq AND ((#status = :scheduled AND nextAttemptAt < :due) ' +
            'OR (#status = :inFlight AND leaseUntil < :dueMs))',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: {
            ':scheduled': 'scheduled',
            ':inFlight': 'in_flight',
            ':at': at,
            ':one': 1,
            ':seq': delivery.seq,
            ':due': iso(dueBeforeMs),
            ':dueMs': dueBeforeMs,
          },
        }),
      ),
    );
    return updated !== undefined;
  }

  async listDead(appId: string, limit: number, cursor?: string): Promise<Page<Delivery>> {
    const page = await this.page<Delivery>('gsi2', keys.deadByApp(appId), limit, cursor);
    return { ...page, items: page.items.map(publicDelivery) };
  }

  // Heartbeats

  async beat(
    appId: string,
    name: string,
    { everyMinutes, graceMinutes }: Pick<Heartbeat, 'everyMinutes' | 'graceMinutes'>,
  ): Promise<Heartbeat> {
    const nowMs = this.now();
    const at = iso(nowMs);
    const dueAt = iso(nowMs + (everyMinutes + graceMinutes) * 60_000);
    const { Attributes } = await this.db.send(
      new UpdateCommand({
        TableName: this.table,
        Key: keys.heartbeat(appId, name),
        UpdateExpression:
          'SET kind = :kind, appId = :app, #name = :name, everyMinutes = :every, ' +
          'graceMinutes = :grace, #status = :up, lastBeatAt = :at, dueAt = :due, ' +
          'createdAt = if_not_exists(createdAt, :at), gsi1pk = :index, gsi1sk = :due',
        ExpressionAttributeNames: { '#name': 'name', '#status': 'status' },
        ExpressionAttributeValues: {
          ':kind': 'heartbeat',
          ':app': appId,
          ':name': name,
          ':every': everyMinutes,
          ':grace': graceMinutes,
          ':up': 'up',
          ':at': at,
          ':due': dueAt,
          ':index': keys.heartbeatsUp,
        },
        ReturnValues: 'ALL_NEW',
      }),
    );
    return strip<Heartbeat>(Attributes!);
  }

  getHeartbeat(appId: string, name: string): Promise<Heartbeat | undefined> {
    return this.get<Heartbeat>(keys.heartbeat(appId, name));
  }

  async listHeartbeats(appId: string): Promise<Heartbeat[]> {
    const { pk, sk } = keys.heartbeat(appId, '');
    const { Items = [] } = await this.db.send(
      new QueryCommand({
        TableName: this.table,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :sk)',
        ExpressionAttributeValues: { ':pk': pk, ':sk': sk },
        ConsistentRead: true,
      }),
    );
    return Items.map((item) => strip<Heartbeat>(item));
  }

  async deleteHeartbeat(appId: string, name: string): Promise<boolean> {
    const { Attributes } = await this.db.send(
      new DeleteCommand({
        TableName: this.table,
        Key: keys.heartbeat(appId, name),
        ReturnValues: 'ALL_OLD',
      }),
    );
    return Attributes !== undefined;
  }

  /** The most overdue first. */
  async lateHeartbeats(limit: number): Promise<Heartbeat[]> {
    const { Items = [] } = await this.db.send(
      new QueryCommand({
        TableName: this.table,
        IndexName: 'gsi1',
        KeyConditionExpression: 'gsi1pk = :index AND gsi1sk <= :now',
        ExpressionAttributeValues: { ':index': keys.heartbeatsUp, ':now': iso(this.now()) },
        Limit: limit,
      }),
    );
    return Items.map((item) => strip<Heartbeat>(item));
  }

  /** Does nothing if it gave a beat in the meantime. */
  async markDown(heartbeat: Heartbeat): Promise<boolean> {
    const updated = await this.conditional(() =>
      this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key: keys.heartbeat(heartbeat.appId, heartbeat.name),
          UpdateExpression: 'SET #status = :down REMOVE gsi1pk, gsi1sk',
          ConditionExpression: 'dueAt = :due',
          ExpressionAttributeNames: { '#status': 'status' },
          ExpressionAttributeValues: { ':down': 'down', ':due': heartbeat.dueAt },
        }),
      ),
    );
    return updated !== undefined;
  }

  // Stats

  /** Approximate on purpose: a stream batch processed twice counts twice. Attempts are the truth. */
  async addStats(appId: string, hour: string, delta: StatsDelta): Promise<void> {
    const values: Record<string, number> = {};
    for (const name of ['events', 'delivered', 'dead', 'attempts', 'failedAttempts'] as const) {
      if (delta[name]) values[name] = delta[name];
    }
    delta.latency?.forEach((count, index) => {
      if (count) values[`latency${index}`] = count;
    });
    const names = Object.keys(values);
    if (names.length === 0) return;
    await this.db.send(
      new UpdateCommand({
        TableName: this.table,
        Key: keys.stats(appId, hour),
        UpdateExpression:
          'SET kind = :kind, expiresAt = :ttl ' +
          `ADD ${names.map((name) => `#${name} :${name}`).join(', ')}`,
        ExpressionAttributeNames: Object.fromEntries(names.map((name) => [`#${name}`, name])),
        ExpressionAttributeValues: {
          ...Object.fromEntries(names.map((name) => [`:${name}`, values[name]])),
          ':kind': 'stats',
          ':ttl': epoch(this.now()) + RETENTION_SECONDS,
        },
      }),
    );
  }

  async stats(appId: string, hours: number): Promise<StatsBucket[]> {
    const now = this.now();
    const wanted = Array.from({ length: hours }, (_, i) =>
      hourOf(iso(now - (hours - 1 - i) * 3_600_000)),
    );
    const { Items = [] } = await this.db.send(
      new QueryCommand({
        TableName: this.table,
        KeyConditionExpression: 'pk = :pk AND sk BETWEEN :from AND :to',
        ExpressionAttributeValues: {
          ':pk': `APP#${appId}`,
          ':from': `STAT#${wanted[0]}`,
          ':to': `STAT#${wanted.at(-1)}`,
        },
      }),
    );
    const byHour = new Map(Items.map((item) => [String(item.sk).slice(5), item]));
    return wanted.map((hour) => {
      const item = byHour.get(hour) ?? {};
      const num = (name: string) => (item[name] as number | undefined) ?? 0;
      return {
        hour,
        events: num('events'),
        delivered: num('delivered'),
        dead: num('dead'),
        attempts: num('attempts'),
        failedAttempts: num('failedAttempts'),
        latency: Array.from({ length: LATENCY_BUCKETS_MS.length + 1 }, (_, i) =>
          num(`latency${i}`),
        ),
      };
    });
  }

  // Helpers

  /** Always the latest version: an old one could make a new event look expired and be dropped. */
  private async get<T>(key: { pk: string; sk: string }) {
    const { Item } = await this.db.send(
      new GetCommand({ TableName: this.table, Key: key, ConsistentRead: true }),
    );
    return Item ? strip<T>(Item) : undefined;
  }

  /** Newest first. The cursor holds only the sort key: the partition always comes from the caller. */
  private async page<T>(
    index: 'gsi1' | 'gsi2',
    partition: string,
    limit: number,
    cursor?: string,
  ): Promise<Page<T>> {
    const { Items = [] } = await this.db.send(
      new QueryCommand({
        TableName: this.table,
        IndexName: index,
        KeyConditionExpression: cursor ? '#pk = :pk AND #sk < :cursor' : '#pk = :pk',
        ExpressionAttributeNames: {
          '#pk': `${index}pk`,
          ...(cursor ? { '#sk': `${index}sk` } : {}),
        },
        ExpressionAttributeValues: { ':pk': partition, ...(cursor ? { ':cursor': cursor } : {}) },
        ScanIndexForward: false,
        Limit: limit + 1,
      }),
    );
    const visible = Items.slice(0, limit);
    return {
      items: visible.map((item) => strip<T>(item)),
      cursor: Items.length > limit ? (visible.at(-1)![`${index}sk`] as string) : undefined,
    };
  }

  private async conditional<T>(operation: () => Promise<T>): Promise<T | undefined> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) return undefined;
      throw error;
    }
  }
}

function publicDelivery(delivery: Delivery): Delivery {
  const { leaseToken: _token, leaseUntil: _until, ...rest } = delivery;
  return rest;
}

import type { CreateTableCommandInput } from '@aws-sdk/client-dynamodb';

/** The local table. The CDK stack declares the same keys; a test compares both. */
export const tableDefinition = (TableName: string): CreateTableCommandInput => ({
  TableName,
  BillingMode: 'PAY_PER_REQUEST',
  AttributeDefinitions: ['pk', 'sk', 'gsi1pk', 'gsi1sk', 'gsi2pk', 'gsi2sk'].map((name) => ({
    AttributeName: name,
    AttributeType: 'S' as const,
  })),
  KeySchema: [
    { AttributeName: 'pk', KeyType: 'HASH' },
    { AttributeName: 'sk', KeyType: 'RANGE' },
  ],
  GlobalSecondaryIndexes: ['gsi1', 'gsi2'].map((index) => ({
    IndexName: index,
    KeySchema: [
      { AttributeName: `${index}pk`, KeyType: 'HASH' as const },
      { AttributeName: `${index}sk`, KeyType: 'RANGE' as const },
    ],
    Projection: { ProjectionType: 'ALL' as const },
  })),
  StreamSpecification: { StreamEnabled: true, StreamViewType: 'NEW_AND_OLD_IMAGES' },
});

export const keys = {
  app: (appId: string) => ({ pk: `APP#${appId}`, sk: 'META' }),
  apiKey: (hash: string) => ({ pk: `KEY#${hash}`, sk: 'META' }),
  endpoint: (appId: string, id: string) => ({ pk: `APP#${appId}`, sk: `EP#${id}` }),
  idempotency: (appId: string, key: string) => ({ pk: `APP#${appId}`, sk: `IDEM#${key}` }),
  stats: (appId: string, hour: string) => ({ pk: `APP#${appId}`, sk: `STAT#${hour}` }),
  // An event, its deliveries, attempts and diagnoses share a partition: one query reads it all.
  event: (id: string) => ({ pk: `EV#${id}`, sk: 'META' }),
  delivery: (eventId: string, endpointId: string) => ({
    pk: `EV#${eventId}`,
    sk: `DL#${endpointId}`,
  }),
  attempt: (eventId: string, endpointId: string, n: number) => ({
    pk: `EV#${eventId}`,
    sk: `AT#${endpointId}#${String(n).padStart(4, '0')}`,
  }),
  diagnosis: (eventId: string, endpointId: string) => ({
    pk: `EV#${eventId}`,
    sk: `DX#${endpointId}`,
  }),
  heartbeat: (appId: string, name: string) => ({ pk: `APP#${appId}`, sk: `HB#${name}` }),
  // Only the ones that are up carry it, sorted by due time: checking reads only what is late.
  heartbeatsUp: 'HEARTBEATS',
  // Only apps carry it: listing them never reads anything else.
  apps: 'APPS',
  eventsByApp: (appId: string) => `APP#${appId}#EV`,
  // Only dead deliveries carry these attributes, so the index stays tiny.
  deadByApp: (appId: string) => `APP#${appId}#DEAD`,
};

export const RETENTION_SECONDS = 30 * 24 * 60 * 60;
export const IDEMPOTENCY_SECONDS = 24 * 60 * 60;

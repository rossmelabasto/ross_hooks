import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createApi, createDeliverer, createDispatcher, depsFromEnv } from '@ross-hooks/functions';
import {
  type Behaviour,
  createLocalResources,
  pollQueue,
  pollStream,
  serveApi,
  startReceiver,
  useLocalAws,
} from './runtime/index.ts';

const API_PORT = 14000;
const RECEIVER_PORT = 14100;
const STATE_DIR = new URL('../../.local/', import.meta.url);
const STATE_FILE = new URL('dev.json', STATE_DIR);

/** The path decides how the fake customer behaves. */
const behaviour: Behaviour = ({ path }, times) => {
  if (path === '/flaky') return times < 3 ? 503 : 200;
  if (path === '/down') return 500;
  if (path === '/unauthorized') return 401;
  if (path === '/rate-limited') return times < 2 ? 429 : 200;
  if (path === '/slow') return 'hang';
  if (path === '/crash') return 'drop';
  return 200;
};

useLocalAws();
const resources = await createLocalResources('ross-hooks-dev');
Object.assign(process.env, {
  TABLE_NAME: resources.tableName,
  DELIVERIES_QUEUE_URL: resources.deliveriesUrl,
  DIAGNOSES_QUEUE_URL: resources.diagnosesUrl,
  ALLOW_PRIVATE_TARGETS: 'true',
  RETRY_SCHEDULE_SECONDS: process.env.RETRY_SCHEDULE_SECONDS ?? '2,4,8',
  DELIVERY_TIMEOUT_MS: process.env.DELIVERY_TIMEOUT_MS ?? '3000',
});
const deps = depsFromEnv();

async function devKey(): Promise<string> {
  try {
    const { apiKey } = JSON.parse(readFileSync(STATE_FILE, 'utf8')) as { apiKey: string };
    // The emulator forgets everything when its container restarts.
    if (await deps.store.authenticate(apiKey)) return apiKey;
  } catch {
    // First run.
  }
  return (await deps.store.createApp('Local development')).apiKey;
}

const apiKey = await devKey();
mkdirSync(STATE_DIR, { recursive: true });
writeFileSync(
  STATE_FILE,
  JSON.stringify(
    {
      apiUrl: `http://127.0.0.1:${API_PORT}`,
      apiKey,
      receiverUrl: `http://127.0.0.1:${RECEIVER_PORT}`,
      tableName: resources.tableName,
      diagnosesQueueUrl: resources.diagnosesUrl,
      dynamodbEndpoint: process.env.DYNAMODB_ENDPOINT,
      sqsEndpoint: process.env.SQS_ENDPOINT,
    },
    null,
    2,
  ),
  { mode: 0o600 },
);

const server = await serveApi(createApi(deps), API_PORT);
const receiver = await startReceiver(behaviour, { port: RECEIVER_PORT });
const runners = [
  pollStream(resources.streamArn, createDispatcher(deps)),
  pollQueue(resources.deliveriesUrl, createDeliverer(deps)),
];
console.info(`API       http://127.0.0.1:${API_PORT}`);
console.info(
  `Receiver  http://127.0.0.1:${RECEIVER_PORT}  /ok /flaky /slow /down /unauthorized /crash`,
);
console.info('API key   saved in .local/dev.json');

const stop = async () => {
  await Promise.all(runners.map((runner) => runner.stop()));
  await receiver.stop();
  server.closeAllConnections();
  server.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

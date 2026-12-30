import { createDemo, depsFromEnv, reconcile, runDemo } from '@ross-hooks/functions';

const USAGE = `usage, with TABLE_NAME set:
  pnpm admin create-app <name>      create an app and print its API key
  pnpm admin create-read-key <app>  print a key that can look but not change anything
  pnpm admin create-demo <url>      create the public demo; <url> is the address of the dashboard
  pnpm admin run-demo <app id>      publish 40 sample events now
  pnpm admin reconcile <app id>     restart deliveries of the last 24 h now, without waiting an hour
  pnpm admin index-app <app id>     include an app created before the hourly check existed`;
const HOUR_MS = 3_600_000;
const STUCK_AFTER_MS = 15 * 60_000;

const [command, ...words] = process.argv.slice(2);
const argument = words.join(' ').trim();

if (command === 'create-app' && argument) {
  const { app, apiKey } = await depsFromEnv().store.createApp(argument);
  console.info(`app      ${app.id}\nAPI key  ${apiKey}`);
  console.info('\nThe key is shown only now: the table keeps its hash.');
} else if (command === 'create-read-key' && argument) {
  const key = await depsFromEnv().store.createKey(argument, 'read');
  if (!key) throw new Error(`there is no app ${argument}`);
  console.info(`read-only key  ${key}`);
} else if (command === 'create-demo' && URL.canParse(argument)) {
  const { app, readOnlyKey } = await createDemo(depsFromEnv().store, argument);
  console.info(`demo app       ${app.id}\nread-only key  ${readOnlyKey}`);
} else if (command === 'run-demo' && argument) {
  const { store } = depsFromEnv();
  for (let i = 0; i < 40; i++) await runDemo(store, argument);
} else if (command === 'reconcile' && argument) {
  const options = { sinceMs: 24 * HOUR_MS, stuckAfterMs: STUCK_AFTER_MS };
  console.info(await reconcile(depsFromEnv().store, argument, options));
} else if (command === 'index-app' && argument) {
  if (!(await depsFromEnv().store.indexApp(argument)))
    throw new Error(`there is no app ${argument}`);
  console.info('the hourly check now covers this app');
} else {
  console.error(USAGE);
  process.exit(1);
}

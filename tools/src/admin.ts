import { depsFromEnv, reconcile } from '@ross-hooks/functions';

const USAGE = `usage, with TABLE_NAME set:
  pnpm admin create-app <name>      create an app and print its API key
  pnpm admin reconcile <app id>     restart deliveries of the last 24 h that lost their message`;
const HOUR_MS = 3_600_000;
const STUCK_AFTER_MS = 15 * 60_000;

const [command, ...words] = process.argv.slice(2);
const argument = words.join(' ').trim();

if (command === 'create-app' && argument) {
  const { app, apiKey } = await depsFromEnv().store.createApp(argument);
  console.info(`app      ${app.id}\nAPI key  ${apiKey}`);
  console.info('\nThe key is shown only now: the table keeps its hash.');
} else if (command === 'reconcile' && argument) {
  const options = { sinceMs: 24 * HOUR_MS, stuckAfterMs: STUCK_AFTER_MS };
  console.info(await reconcile(depsFromEnv().store, argument, options));
} else {
  console.error(USAGE);
  process.exit(1);
}

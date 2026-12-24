import { depsFromEnv } from '@ross-hooks/functions';

/** Apps are created from here, by whoever has access to the table. There is no public sign-up. */
const [command, ...words] = process.argv.slice(2);
const name = words.join(' ').trim();
if (command !== 'create-app' || !name) {
  console.error('usage: TABLE_NAME=<table> pnpm admin create-app <name>');
  process.exit(1);
}
const { app, apiKey } = await depsFromEnv().store.createApp(name);
console.info(
  `app      ${app.id}\nAPI key  ${apiKey}\n\nThe key is shown only now: the table keeps its hash.`,
);

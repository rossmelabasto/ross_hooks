import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

export interface Config {
  url: string;
  apiKey: string;
  allowReplays: boolean;
}

export class ConfigError extends Error {}

export function loadConfig(argv: string[], env: NodeJS.ProcessEnv): Config {
  const { values } = attempt(() =>
    parseArgs({ args: argv, options: { 'allow-replays': { type: 'boolean', default: false } } }),
  );
  if (!env.ROSS_HOOKS_URL) throw new ConfigError('Set ROSS_HOOKS_URL to the address of the API.');
  const file = env.ROSS_HOOKS_KEY_FILE;
  const apiKey = (
    file ? attempt(() => readFileSync(file, 'utf8')) : (env.ROSS_HOOKS_KEY ?? '')
  ).trim();
  // Checked here so that a file with something else in it is never sent anywhere.
  if (!/^rhk_[\w-]{32}$/.test(apiKey)) {
    throw new ConfigError(
      'Set ROSS_HOOKS_KEY_FILE to a file with only the API key, or ROSS_HOOKS_KEY to the key.',
    );
  }
  return { url: env.ROSS_HOOKS_URL, apiKey, allowReplays: values['allow-replays'] };
}

function attempt<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw new ConfigError((error as Error).message);
  }
}

#!/usr/bin/env node
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { RossHooks, RossHooksError } from 'ross-hooks';
import { ConfigError, loadConfig } from './config.ts';
import { createServer } from './server.ts';

// stdout belongs to the protocol, so everything for people goes to stderr.
const log = (message: string) => console.error(`ross-hooks-mcp: ${message}`);

try {
  const { url, apiKey, allowReplays } = loadConfig(process.argv.slice(2), process.env);
  const hooks = new RossHooks({ url, apiKey });
  const { access } = await hooks.me();
  if (allowReplays && access !== 'full') {
    throw new ConfigError('--allow-replays needs a key with full access.');
  }
  if (!allowReplays && access === 'full') {
    log('sending again is off, but this key could do it. A read-only key is safer.');
  }
  serveStdio(() => createServer(hooks, { allowReplays }));
} catch (error) {
  const expected = [ConfigError, RossHooksError, TypeError].some((type) => error instanceof type);
  if (!expected) throw error;
  log((error as Error).message);
  process.exitCode = 1;
}

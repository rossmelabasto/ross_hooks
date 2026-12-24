import { runDemo } from '../demo.ts';
import { depsFromEnv } from '../env.ts';

const { store } = depsFromEnv();
const appId = process.env.DEMO_APP_ID;

export const handler = async (): Promise<void> => {
  if (!appId) throw new Error('missing environment variable DEMO_APP_ID');
  await runDemo(store, appId);
};

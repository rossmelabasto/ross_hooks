import { depsFromEnv } from '../env.ts';
import { checkHeartbeats } from '../heartbeats.ts';

const { store } = depsFromEnv();

export const handler = async (): Promise<void> => {
  await checkHeartbeats(store);
};

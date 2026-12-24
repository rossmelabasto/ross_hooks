import { createDispatcher } from '../dispatcher.ts';
import { depsFromEnv } from '../env.ts';

export const handler = createDispatcher(depsFromEnv());

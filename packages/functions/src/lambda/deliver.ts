import { createDeliverer } from '../deliver.ts';
import { depsFromEnv } from '../env.ts';

export const handler = createDeliverer(depsFromEnv());

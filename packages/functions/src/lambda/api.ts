import { createApi } from '../api.ts';
import { depsFromEnv } from '../env.ts';

export const handler = createApi(depsFromEnv());

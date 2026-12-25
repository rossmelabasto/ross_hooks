import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: [
            'packages/*/test/**/*.test.ts',
            'infra/test/**/*.test.ts',
            'examples/*/test/**/*.test.ts',
          ],
          exclude: ['**/*.int.test.ts', '**/node_modules/**'],
        },
      },
      {
        test: {
          name: 'integration',
          include: ['packages/*/test/**/*.int.test.ts', 'tools/test/**/*.int.test.ts'],
          testTimeout: 40_000,
          hookTimeout: 30_000,
          fileParallelism: false,
        },
      },
      // Apart, because each needs its own containers.
      ...['payments-ledger', 'kafka'].map((example) => ({
        test: {
          name: example,
          include: [`examples/${example}/test/**/*.int.test.ts`],
          testTimeout: 40_000,
          hookTimeout: 30_000,
          fileParallelism: false,
        },
      })),
    ],
  },
});

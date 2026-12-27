import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@kimi-bot/protocol': path.resolve(__dirname, 'packages/protocol/src/index.ts'),
      '@kimi-bot/kimi-adapter': path.resolve(__dirname, 'packages/kimi-adapter/src/index.ts'),
      '@kimi-bot/storage': path.resolve(__dirname, 'packages/storage/src/index.ts'),
      '@kimi-bot/core': path.resolve(__dirname, 'packages/core/src/index.ts'),
      '@kimi-bot/tools': path.resolve(__dirname, 'packages/tools/src/index.ts'),
    },
  },
  test: {
    include: ['test/unit/**/*.test.ts', 'test/integration/**/*.test.ts'],
    testTimeout: 20000,
    hookTimeout: 20000,
    pool: 'forks',
  },
});

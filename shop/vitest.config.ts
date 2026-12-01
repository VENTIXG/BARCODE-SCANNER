import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['./tests/setup.ts'],
    pool: 'forks',
    hookTimeout: 60_000,
    testTimeout: 60_000,
  },
});

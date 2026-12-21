import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // Embedded PostgreSQL and real password hashing are resource-intensive on CI and local machines.
    fileParallelism: false,
    testTimeout: 60000,
  },
});

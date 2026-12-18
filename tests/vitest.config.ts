import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Integration tests share one running stack, and the resilience test restarts part of it.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});

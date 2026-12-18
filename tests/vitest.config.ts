import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The end-to-end client tests import the web app's modules, which use this alias.
  resolve: { alias: { '@': path.join(import.meta.dirname, '../apps/web/src') } },
  test: {
    // Integration tests share one running stack, and the resilience test restarts part of it.
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});

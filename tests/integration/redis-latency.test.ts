import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HoldRateLimiter } from '../../apps/server/src/platform/rate-limit/hold-rate-limiter.js';
import {
  COMMAND_TIMEOUT_MS,
  RedisClient,
} from '../../apps/server/src/platform/redis/redis-client.js';
import { newUser } from '../support/api.js';
import { createRedis, REDIS_URL } from '../support/stack.js';

// The API's Redis client against the real Redis from Compose.

const redis = new RedisClient(REDIS_URL);
const admin = createRedis();
const limiter = new HoldRateLimiter(redis);
// The limiter logs when Redis is unavailable; keep the test output quiet.
Object.assign(limiter, { logger: { error() {} } });

beforeAll(async () => {
  // Commands fail while the client is still connecting: it keeps no offline queue.
  if (redis.status !== 'ready') await new Promise((resolve) => redis.once('ready', resolve));
});
afterAll(async () => {
  if (keysUsed.size) await admin.del(...[...keysUsed].map((user) => `rate-limit:holds:${user}`));
  redis.disconnect();
  admin.disconnect();
});

const keysUsed = new Set<string>();
const user = () => {
  const name = newUser('redis');
  keysUsed.add(name);
  return name;
};

/**
 * Keeps the event loop busy, as a burst of requests does. The work runs in the check phase
 * (setImmediate), so the loop then reaches its timers before it reads the socket: a command
 * timer that expired meanwhile fires before the reply that is already waiting is handled.
 */
const blockEventLoop = (ms: number) =>
  new Promise<void>((resolve) =>
    setImmediate(() => {
      const until = performance.now() + ms;
      while (performance.now() < until) {
        // busy
      }
      resolve();
    }),
  );

describe('the rate limiter under a busy event loop', () => {
  it('keeps a reply that arrived while the event loop was blocked for 400 ms', async () => {
    const admission = limiter.admit(user(), crypto.randomUUID());
    await blockEventLoop(400);
    await expect(admission).resolves.toEqual({ kind: 'admitted' });
  });

  it('still fails closed, within the timeout, when a connected Redis stops answering', async () => {
    await admin.call('CLIENT', 'PAUSE', String(COMMAND_TIMEOUT_MS + 1_000), 'ALL');
    try {
      const start = performance.now();
      const admission = await limiter.admit(user(), crypto.randomUUID());
      const elapsed = performance.now() - start;
      expect(admission).toEqual({ kind: 'unavailable' });
      expect(elapsed).toBeGreaterThanOrEqual(COMMAND_TIMEOUT_MS - 50);
      expect(elapsed).toBeLessThan(COMMAND_TIMEOUT_MS + 500);
    } finally {
      await admin.call('CLIENT', 'UNPAUSE');
    }
  });
});

import { Injectable, Logger } from '@nestjs/common';
import { RedisClient } from '../redis/redis-client.js';

export const HOLD_REQUESTS_PER_WINDOW = 10;
const WINDOW_MS = 60_000;

export type Admission =
  { kind: 'admitted' } | { kind: 'limited'; retryAfterSeconds: number } | { kind: 'unavailable' };

/**
 * Sliding window over the last 60 seconds, in one atomic script with Redis's own clock, so the
 * count is shared by every API instance.
 *
 * Each HTTP request has its own attempt id. Recording the same id twice counts once, because the
 * Redis client resends a command whose reply was lost. Rejected requests are not recorded:
 * otherwise a client that keeps retrying would never get in, and Retry-After would be wrong.
 */
const ADMIT_SCRIPT = `
local key, attempt = KEYS[1], ARGV[1]
local limit, window = tonumber(ARGV[2]), tonumber(ARGV[3])
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
if redis.call('ZSCORE', key, attempt) then
  return {1, 0}
end
if redis.call('ZCARD', key) < limit then
  redis.call('ZADD', key, now, attempt)
  redis.call('PEXPIRE', key, window)
  return {1, 0}
end
local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
return {0, tonumber(oldest[2]) + window - now}
`;

export const holdRateLimitKey = (userId: string) => `rate-limit:holds:${userId}`;

@Injectable()
export class HoldRateLimiter {
  private readonly logger = new Logger(HoldRateLimiter.name);

  constructor(private readonly redis: RedisClient) {}

  async admit(userId: string, attemptId: string): Promise<Admission> {
    try {
      const [admitted, retryAfterMs] = (await this.redis.eval(
        ADMIT_SCRIPT,
        1,
        holdRateLimitKey(userId),
        attemptId,
        HOLD_REQUESTS_PER_WINDOW,
        WINDOW_MS,
      )) as [number, number];
      if (admitted === 1) return { kind: 'admitted' };
      return { kind: 'limited', retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
    } catch (error) {
      // Fail closed: without Redis the limit cannot be enforced across instances.
      this.logger.error(`Rate limiter unavailable: ${(error as Error).message}`);
      return { kind: 'unavailable' };
    }
  }
}

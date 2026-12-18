import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { decodeUserIdHeader, InvalidUserIdError } from '@seat-booking/contracts';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ApiError } from '../http/api-error.js';
import { RedisClient } from '../redis/redis-client.js';

export const HOLD_REQUESTS_PER_WINDOW = 10;
const WINDOW_MS = 60_000;

export type Admission =
  { kind: 'admitted' } | { kind: 'limited'; retryAfterSeconds: number } | { kind: 'unavailable' };

export function notAdmitted(admission: Exclude<Admission, { kind: 'admitted' }>): ApiError {
  if (admission.kind === 'unavailable') {
    return new ApiError(
      503,
      'SERVICE_UNAVAILABLE',
      'Seats cannot be held right now. Please try again shortly.',
    );
  }
  const seconds = admission.retryAfterSeconds;
  return new ApiError(
    429,
    'RATE_LIMITED',
    `Too many hold requests. Try again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`,
    {},
    { 'Retry-After': String(seconds) },
  );
}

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

const ADMISSION = 'holdAdmission';

/** The limiter's decision for this HTTP request, if `admitBeforeParsing` took one. */
export function admissionOf(response: Response): Admission | undefined {
  return (response.locals as Record<string, Admission | undefined>)[ADMISSION];
}

/**
 * Asks the limiter before the body is parsed and before the path is validated, so that a hold
 * request with malformed JSON or a malformed event id still counts (R8). Must be registered ahead
 * of the body parsers. Requests without a valid X-User-Id cannot be counted against anyone; the
 * route answers them 400. Route code reads the decision with `admissionOf`, and asks the limiter
 * itself only if no decision was taken here.
 */
export function admitBeforeParsing(limiter: HoldRateLimiter, route: RegExp): RequestHandler {
  return (request: Request, response: Response, next: NextFunction) => {
    if (request.method !== 'POST' || !route.test(request.path)) return next();
    let userId: string;
    try {
      userId = decodeUserIdHeader(firstHeader(request.headers['x-user-id']));
    } catch (error) {
      if (error instanceof InvalidUserIdError) return next();
      return next(error);
    }
    limiter.admit(userId, randomUUID()).then((admission) => {
      (response.locals as Record<string, Admission>)[ADMISSION] = admission;
      next();
    }, next);
  };
}

const firstHeader = (header: string | string[] | undefined) =>
  Array.isArray(header) ? header.join(',') : header;

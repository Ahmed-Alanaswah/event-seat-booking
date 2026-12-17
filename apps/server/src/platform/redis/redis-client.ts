import { Redis } from 'ioredis';

/**
 * Redis with bounded latency. Commands fail quickly instead of queueing while Redis is away, so
 * a request never hangs on it.
 */
export class RedisClient extends Redis {
  constructor(url: string) {
    super(url, {
      commandTimeout: 250,
      connectTimeout: 2_000,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      retryStrategy: (attempt) => Math.min(attempt * 100, 2_000),
    });
    // ioredis reconnects by itself, but an unhandled "error" event would end the process.
    this.on('error', (error: Error) => {
      console.error(`Redis connection problem: ${error.message}`);
    });
  }
}

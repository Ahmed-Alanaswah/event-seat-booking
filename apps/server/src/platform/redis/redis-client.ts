import { Redis } from 'ioredis';

/**
 * Measured from sending the command to handling its reply, so it includes any time the API's own
 * event loop is busy. Under a burst of hold requests the loop stalled for up to 136 ms; with the
 * earlier 250 ms, replies Redis had sent within a millisecond were dropped as timeouts.
 */
export const COMMAND_TIMEOUT_MS = 1_000;

/**
 * Redis with bounded latency. Commands fail at once instead of queueing while Redis is
 * disconnected, and within COMMAND_TIMEOUT_MS when a connected Redis stops answering, so a
 * request never hangs on it.
 */
export class RedisClient extends Redis {
  constructor(url: string) {
    super(url, {
      commandTimeout: COMMAND_TIMEOUT_MS,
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

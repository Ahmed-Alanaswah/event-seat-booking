import { ApiNetworkError, ApiRequestError } from './api-client';

/**
 * True when a failed request may be repeated with the same Idempotency-Key.
 *
 * The server stores every 2xx and 4xx answer under the key, except 429; it never stores 429 or
 * 5xx. After a network error the outcome is unknown, and the same key either replays the stored
 * answer or runs the request for the first time. A stored business error (409 and the like) would
 * be replayed for 24 hours, so a new attempt after one needs a new key.
 */
export function keyMayBeReused(error: unknown): boolean {
  if (error instanceof ApiNetworkError) return true;
  if (error instanceof ApiRequestError) return error.status === 429 || error.status >= 500;
  return false;
}

/**
 * Idempotency keys per intent, such as "hold these seats" or "confirm this hold". Repeating an
 * intent whose outcome is unknown reuses its key, so a retried hold or confirm takes effect at
 * most once. Any definite answer retires the key.
 */
export class IntentKeys {
  private readonly keys = new Map<string, string>();

  constructor(private readonly newKey: () => string = () => crypto.randomUUID()) {}

  keyFor(intent: string): string {
    let key = this.keys.get(intent);
    if (key === undefined) {
      key = this.newKey();
      this.keys.set(intent, key);
    }
    return key;
  }

  /** Call after every attempt, with its error, or nothing after a success. */
  settle(intent: string, error?: unknown): void {
    if (error === undefined || error === null || !keyMayBeReused(error)) this.keys.delete(intent);
  }
}

/** The same seats in any order are the same intent. */
export const holdIntent = (eventId: string, seatIds: readonly string[]) =>
  `hold:${eventId}:${[...seatIds].sort().join(',')}`;

export const confirmIntent = (holdId: string) => `confirm:${holdId}`;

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

/** A seat id's place in the venue: section, then row, then seat number. */
function seatOrder(seatId: string): [string, number, number] {
  const [section = '', row = '0', seat = '0'] = seatId.split('-');
  return [section, Number(row), Number(seat)];
}

/**
 * The seats in venue order. A hold request sends them in this order, and its intent key is
 * derived from the same list, so a retry that reuses the key always sends the same body: the
 * server answers a key reused with a different body with 422.
 */
export function canonicalSeatIds(seatIds: readonly string[]): string[] {
  return [...seatIds].sort((a, b) => {
    const [sectionA, rowA, seatA] = seatOrder(a);
    const [sectionB, rowB, seatB] = seatOrder(b);
    return sectionA.localeCompare(sectionB) || rowA - rowB || seatA - seatB;
  });
}

/** The same seats in any order are the same intent. */
export const holdIntent = (eventId: string, seatIds: readonly string[]) =>
  `hold:${eventId}:${canonicalSeatIds(seatIds).join(',')}`;

export const confirmIntent = (holdId: string) => `confirm:${holdId}`;

import { ApiNetworkError, type ApiClient } from '@/lib/api-client';
import { canonicalSeatIds, confirmIntent, holdIntent, type IntentKeys } from '@/lib/idempotency';

/**
 * Holds and confirms are retried twice when their outcome is unknown (no answer, or a success
 * whose body could not be read), with the same key.
 */
export const retryUnknownOutcome = (failureCount: number, error: unknown) =>
  failureCount < 2 && error instanceof ApiNetworkError;
export const retryDelay = (attempt: number) => 400 * 2 ** attempt;

/** Sends the seats in the order their intent key is derived from: see canonicalSeatIds. */
export const requestHold = (
  api: ApiClient,
  keys: IntentKeys,
  eventId: string,
  seatIds: readonly string[],
) => api.createHold(eventId, canonicalSeatIds(seatIds), keys.keyFor(holdIntent(eventId, seatIds)));

export const requestConfirm = (api: ApiClient, keys: IntentKeys, holdId: string) =>
  api.confirmHold(holdId, keys.keyFor(confirmIntent(holdId)));

import { ERROR_CODES, type ErrorCode } from '@seat-booking/contracts';
import { ApiNetworkError, ApiRequestError } from '@/lib/api-client';

/** Every API error code, plus the two cases without one. Each has a translated message. */
export type ErrorKind = ErrorCode | 'NETWORK' | 'UNKNOWN';

export interface DescribedError {
  kind: ErrorKind;
  /** Seats named by SEAT_UNAVAILABLE. */
  seats: string[];
  /** From the Retry-After header of 429 and 503 answers. */
  retryAfterSeconds: number | null;
}

const KNOWN_CODES: ReadonlySet<string> = new Set(ERROR_CODES);

export function describeError(error: unknown): DescribedError {
  if (error instanceof ApiNetworkError) {
    return { kind: 'NETWORK', seats: [], retryAfterSeconds: null };
  }
  if (error instanceof ApiRequestError) {
    const code = error.code;
    return {
      kind: code !== undefined && KNOWN_CODES.has(code) ? code : 'UNKNOWN',
      seats: error.body?.error.unavailable ?? [],
      retryAfterSeconds: error.retryAfterSeconds,
    };
  }
  return { kind: 'UNKNOWN', seats: [], retryAfterSeconds: null };
}

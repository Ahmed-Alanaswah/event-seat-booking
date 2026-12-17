/** Error codes named in the assignment. */
const ASSIGNMENT_ERROR_CODES = [
  'INVALID_REQUEST',
  'SEAT_UNAVAILABLE',
  'ACTIVE_HOLD_EXISTS',
  'IDEMPOTENCY_KEY_REUSED',
  'RATE_LIMITED',
  'HOLD_NOT_FOUND',
  'HOLD_EXPIRED',
  'HOLD_NOT_ACTIVE',
  'ALREADY_ON_WAITLIST',
] as const;

/** Codes for cases the assignment leaves open. See "Assumptions" in the README. */
const ADDED_ERROR_CODES = [
  'NOT_FOUND',
  'EVENT_NOT_FOUND',
  'WAITLIST_ENTRY_NOT_FOUND',
  'WAITLIST_ENTRY_NOT_WAITING',
  'SERVICE_UNAVAILABLE',
  'INTERNAL_ERROR',
] as const;

export const ERROR_CODES = [...ASSIGNMENT_ERROR_CODES, ...ADDED_ERROR_CODES] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ErrorResponse {
  error: {
    code: ErrorCode;
    message: string;
    /** Only with SEAT_UNAVAILABLE. */
    unavailable?: string[];
  };
}

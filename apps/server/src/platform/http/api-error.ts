import type { ErrorCode } from '@seat-booking/contracts';

/** A failure the client should see, in the contract's error format. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

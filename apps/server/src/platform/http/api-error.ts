import type { ErrorCode, ErrorResponse } from '@seat-booking/contracts';

/** A failure the client should see, in the contract's error format. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details: { unavailable?: string[] } = {},
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }

  toBody(): ErrorResponse {
    return { error: { code: this.code, message: this.message, ...this.details } };
  }
}

export const invalidRequest = (message: string) => new ApiError(400, 'INVALID_REQUEST', message);

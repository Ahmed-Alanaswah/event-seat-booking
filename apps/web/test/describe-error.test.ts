import { ERROR_CODES } from '@seat-booking/contracts';
import { describe, expect, it } from 'vitest';
import { describeError } from '@/features/feedback/describe-error';
import { ApiNetworkError, ApiRequestError } from '@/lib/api-client';

describe('describeError', () => {
  it('passes through every API error code', () => {
    for (const code of ERROR_CODES) {
      const error = new ApiRequestError(400, { error: { code, message: 'x' } }, null);
      expect(describeError(error).kind).toBe(code);
    }
  });

  it('keeps the unavailable seats and the Retry-After wait', () => {
    const conflict = new ApiRequestError(
      409,
      { error: { code: 'SEAT_UNAVAILABLE', message: 'x', unavailable: ['A-1-1'] } },
      null,
    );
    expect(describeError(conflict).seats).toEqual(['A-1-1']);
    const limited = new ApiRequestError(429, { error: { code: 'RATE_LIMITED', message: 'x' } }, 17);
    expect(describeError(limited)).toEqual({
      kind: 'RATE_LIMITED',
      seats: [],
      retryAfterSeconds: 17,
    });
  });

  it('names network failures and anything it does not know', () => {
    expect(describeError(new ApiNetworkError(new TypeError('offline'))).kind).toBe('NETWORK');
    expect(describeError(new ApiRequestError(502, null, null)).kind).toBe('UNKNOWN');
    const strange = { error: { code: 'NEW_CODE', message: 'x' } } as never;
    expect(describeError(new ApiRequestError(400, strange, null)).kind).toBe('UNKNOWN');
    expect(describeError(new Error('bug')).kind).toBe('UNKNOWN');
  });
});

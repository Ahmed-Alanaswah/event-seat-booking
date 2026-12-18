import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiNetworkError,
  ApiRequestError,
  ApiUnreadableResponseError,
  createApiClient,
} from '@/lib/api-client';
import { keyMayBeReused } from '@/lib/idempotency';

const HOLD = {
  holdId: 'hold-1',
  seatIds: ['A-1-1'],
  status: 'active',
  expiresAt: '2027-06-20T17:10:00.000Z',
};

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

/** A response whose connection drops after the status line and part of the body. */
const interrupted = (status: number) =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"holdId":"ho'));
        controller.error(new TypeError('terminated'));
      },
    }),
    { status, headers: { 'Content-Type': 'application/json' } },
  );

function answering(response: Response) {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(response)),
  );
  return createApiClient('Lina', 'http://api.test');
}

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the request to fail');
}

afterEach(() => vi.unstubAllGlobals());

describe('a successful answer that cannot be read', () => {
  it.each([
    ['a body cut off mid-stream', () => interrupted(201)],
    ['a body that is not JSON', () => new Response('<html>', { status: 201 })],
    ['an empty body', () => new Response('', { status: 201 })],
    ['JSON that is not a hold', () => json(201, { holdId: 'hold-1' })],
  ])('is an unknown outcome for a hold: %s', async (_case, response) => {
    const error = await failureOf(answering(response()).createHold('event', ['A-1-1'], 'key'));
    expect(error).toBeInstanceOf(ApiUnreadableResponseError);
    expect(error).toBeInstanceOf(ApiNetworkError);
    expect((error as ApiUnreadableResponseError).status).toBe(201);
    expect(keyMayBeReused(error)).toBe(true);
  });

  it('is an unknown outcome for a confirm', async () => {
    const error = await failureOf(answering(interrupted(200)).confirmHold('hold-1', 'key'));
    expect(error).toBeInstanceOf(ApiUnreadableResponseError);
    expect(keyMayBeReused(error)).toBe(true);
  });

  it('never resolves as null', async () => {
    const result = answering(json(201, null)).createHold('event', ['A-1-1'], 'key');
    await expect(result).rejects.toBeInstanceOf(ApiUnreadableResponseError);
  });
});

describe('answers that are read as before', () => {
  it('returns a complete hold', async () => {
    await expect(answering(json(201, HOLD)).createHold('event', ['A-1-1'], 'key')).resolves.toEqual(
      HOLD,
    );
  });

  it('returns a complete booking', async () => {
    const booking = { bookingId: 'booking-1', seatIds: ['A-1-1'] };
    await expect(answering(json(200, booking)).confirmHold('hold-1', 'key')).resolves.toEqual(
      booking,
    );
  });

  it('accepts an empty 204 answer', async () => {
    await expect(
      answering(new Response(null, { status: 204 })).cancelHold('hold-1'),
    ).resolves.toBeUndefined();
  });

  it('reports an error answer by its code', async () => {
    const body = { error: { code: 'SEAT_UNAVAILABLE', message: 'taken', unavailable: ['A-1-1'] } };
    const error = await failureOf(answering(json(409, body)).createHold('event', ['A-1-1'], 'key'));
    expect(error).toBeInstanceOf(ApiRequestError);
    expect((error as ApiRequestError).code).toBe('SEAT_UNAVAILABLE');
    expect(keyMayBeReused(error)).toBe(false);
  });

  it('keeps the status and Retry-After of an error answer whose body is unreadable', async () => {
    const response = new Response('<html>busy</html>', {
      status: 503,
      headers: { 'Retry-After': '2' },
    });
    const error = await failureOf(answering(response).createHold('event', ['A-1-1'], 'key'));
    expect(error).toBeInstanceOf(ApiRequestError);
    expect([
      (error as ApiRequestError).status,
      (error as ApiRequestError).retryAfterSeconds,
    ]).toEqual([503, 2]);
  });
});

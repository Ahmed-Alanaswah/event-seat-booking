import { MutationObserver, QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  requestConfirm,
  requestHold,
  retryUnknownOutcome,
} from '@/features/booking/booking-requests';
import { createApiClient } from '@/lib/api-client';
import { confirmIntent, holdIntent, IntentKeys } from '@/lib/idempotency';

const EVENT = 'event-1';

interface Sent {
  key: string | null;
  body: string | null;
}

/** Answers each request with the next response in turn and records what was sent. */
function server(responses: (() => Response | Promise<never>)[]) {
  const sent: Sent[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init: RequestInit) => {
      const headers = init.headers as Record<string, string>;
      sent.push({ key: headers['Idempotency-Key'] ?? null, body: (init.body as string) ?? null });
      const next = responses.shift();
      if (!next) throw new Error('unexpected request');
      return Promise.resolve(next());
    }),
  );
  return sent;
}

const created = (seatIds: string[]) =>
  new Response(
    JSON.stringify({
      holdId: 'hold-1',
      seatIds,
      status: 'active',
      expiresAt: '2027-06-20T17:10:00.000Z',
    }),
    { status: 201 },
  );
const booked = () =>
  new Response(JSON.stringify({ bookingId: 'booking-1', seatIds: ['A-1-1'] }), { status: 200 });
const interrupted = (status: number) => () =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"hold'));
        controller.error(new TypeError('terminated'));
      },
    }),
    { status },
  );
const offline = () => Promise.reject(new TypeError('Failed to fetch'));

/** The hold and confirm mutations as useBookingMutations configures them, without React. */
function mutations() {
  const client = new QueryClient();
  const api = createApiClient('Lina', 'http://api.test');
  const keys = new IntentKeys();
  const hold = new MutationObserver(client, {
    mutationFn: (seatIds: string[]) => requestHold(api, keys, EVENT, seatIds),
    retry: retryUnknownOutcome,
    retryDelay: 0,
    onSettled: (_data, error, seatIds) => keys.settle(holdIntent(EVENT, seatIds), error),
  });
  const confirm = new MutationObserver(client, {
    mutationFn: (holdId: string) => requestConfirm(api, keys, holdId),
    retry: retryUnknownOutcome,
    retryDelay: 0,
    onSettled: (_data, error, holdId) => keys.settle(confirmIntent(holdId), error),
  });
  return { hold, confirm };
}

afterEach(() => vi.unstubAllGlobals());

describe('a hold whose success answer was cut off', () => {
  it('is retried with the original key and body, and resolves with the replayed hold', async () => {
    const sent = server([interrupted(201), () => created(['A-1-1'])]);
    const result = await mutations().hold.mutate(['A-1-1']);
    expect(result.holdId).toBe('hold-1');
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  });
});

describe('a confirm whose success answer was cut off', () => {
  it('is retried with the original key and resolves with the booking', async () => {
    const sent = server([interrupted(200), booked]);
    const result = await mutations().confirm.mutate('hold-1');
    expect(result.bookingId).toBe('booking-1');
    expect(sent.map((request) => request.key)).toEqual([sent[0]!.key, sent[0]!.key]);
  });
});

describe('seat order', () => {
  it('sends the seats in venue order, whatever order they were picked in', async () => {
    const sent = server([() => created(['A-2-1', 'A-10-1', 'B-1-1'])]);
    await mutations().hold.mutate(['B-1-1', 'A-10-1', 'A-2-1']);
    expect(JSON.parse(sent[0]!.body!)).toEqual({ seatIds: ['A-2-1', 'A-10-1', 'B-1-1'] });
  });

  it('sends an identical request when the same seats are retried in another order', async () => {
    const { hold } = mutations();
    const sent = server([offline, offline, offline, () => created(['A-10-1', 'B-1-2'])]);
    await expect(hold.mutate(['B-1-2', 'A-10-1'])).rejects.toThrow();
    // The user presses Hold again after picking the same seats in the other order.
    await hold.mutate(['A-10-1', 'B-1-2']);
    expect(sent).toHaveLength(4);
    expect(new Set(sent.map((request) => JSON.stringify(request))).size).toBe(1);
  });
});

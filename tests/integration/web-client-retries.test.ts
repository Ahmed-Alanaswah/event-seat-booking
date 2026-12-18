import { MutationObserver, QueryClient } from '@tanstack/react-query';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  requestConfirm,
  requestHold,
  retryUnknownOutcome,
} from '@/features/booking/booking-requests';
import { createApiClient } from '@/lib/api-client';
import { confirmIntent, holdIntent, IntentKeys } from '@/lib/idempotency';
import { hold as rawHold, newUser } from '../support/api.js';
import {
  auditConsistency,
  createTestEvent,
  disposeTestData,
  holdsOf,
} from '../support/database.js';
import { createPool, PROXY_URL } from '../support/stack.js';

// The web page's own client, retry rule and idempotency keys, against the real stack. The answer
// is lost after the server has committed, as when a connection drops mid-response.

const pool = createPool();
const realFetch = globalThis.fetch;
let eventId: string;

beforeAll(async () => {
  eventId = await createTestEvent(pool);
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  expect(await auditConsistency(pool, eventId)).toEqual([]);
  await disposeTestData(pool);
  await pool.end();
});

type Loss = 'body' | 'connection';

/** Sends the first `lost` requests to the server, then loses their answers; later ones pass. */
function loseAnswers(lost: number, how: Loss) {
  const bodies: string[] = [];
  const keys: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    bodies.push(typeof init.body === 'string' ? init.body : '');
    keys.push((init.headers as Record<string, string>)['Idempotency-Key'] ?? '');
    const response = await realFetch(url, init);
    if (bodies.length > lost) return response;
    const status = response.status;
    await response.arrayBuffer();
    if (how === 'connection') throw new TypeError('fetch failed');
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"hold'));
          controller.error(new TypeError('terminated'));
        },
      }),
      { status },
    );
  });
  return { bodies, keys };
}

function webPage(user: string) {
  const client = new QueryClient();
  const api = createApiClient(user, PROXY_URL);
  const keys = new IntentKeys();
  return {
    hold: new MutationObserver(client, {
      mutationFn: (seatIds: string[]) => requestHold(api, keys, eventId, seatIds),
      retry: retryUnknownOutcome,
      retryDelay: 0,
      onSettled: (_data, error, seatIds) => keys.settle(holdIntent(eventId, seatIds), error),
    }),
    confirm: new MutationObserver(client, {
      mutationFn: (holdId: string) => requestConfirm(api, keys, holdId),
      retry: retryUnknownOutcome,
      retryDelay: 0,
      onSettled: (_data, error, holdId) => keys.settle(confirmIntent(holdId), error),
    }),
  };
}

const bookingsOf = async (user: string) =>
  (
    await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM bookings WHERE event_id = $1 AND user_id = $2',
      [eventId, user],
    )
  ).rows[0]!.n;

describe('the web client after a lost success answer', () => {
  it('retries a hold whose 201 body was cut off, and gets the same hold back', async () => {
    const user = newUser('web');
    const page = webPage(user);
    const sent = loseAnswers(1, 'body');
    const held = await page.hold.mutate(['A-1-2', 'A-1-1']);
    expect(sent.keys).toHaveLength(2);
    expect(new Set(sent.keys).size).toBe(1);
    expect(held.seatIds).toEqual(['A-1-1', 'A-1-2']);
    expect(await holdsOf(pool, eventId, user)).toEqual([{ id: held.holdId, status: 'active' }]);
  });

  it('retries a confirm whose 200 body was cut off, and books once', async () => {
    const user = newUser('web');
    const page = webPage(user);
    const held = await page.hold.mutate(['B-1-1']);
    const sent = loseAnswers(1, 'body');
    const booking = await page.confirm.mutate(held.holdId);
    expect(new Set(sent.keys).size).toBe(1);
    expect(booking.seatIds).toEqual(['B-1-1']);
    expect(await bookingsOf(user)).toBe(1);
  });
});

describe('the web client retrying the same seats in another order', () => {
  it('reuses the key with an identical body, so the server replays instead of answering 422', async () => {
    const user = newUser('web');
    const page = webPage(user);
    // Every attempt reaches the server, but no answer comes back.
    const lost = loseAnswers(3, 'connection');
    await expect(page.hold.mutate(['C-1-2', 'C-1-1'])).rejects.toThrow();
    vi.unstubAllGlobals();

    const sent = loseAnswers(0, 'connection');
    const held = await page.hold.mutate(['C-1-1', 'C-1-2']);
    expect(sent.keys[0]).toBe(lost.keys[0]);
    expect(sent.bodies[0]).toBe(lost.bodies[0]);
    expect(held.seatIds).toEqual(['C-1-1', 'C-1-2']);
    expect(await holdsOf(pool, eventId, user)).toEqual([{ id: held.holdId, status: 'active' }]);
  });

  it('would get 422 if the body kept the picking order (the defect this guards against)', async () => {
    const user = newUser('web');
    const key = crypto.randomUUID();
    expect((await rawHold(eventId, user, ['D-1-2', 'D-1-1'], { idempotencyKey: key })).status).toBe(
      201,
    );
    const reordered = await rawHold(eventId, user, ['D-1-1', 'D-1-2'], { idempotencyKey: key });
    expect([reordered.status, reordered.errorCode()]).toEqual([422, 'IDEMPOTENCY_KEY_REUSED']);
  });
});

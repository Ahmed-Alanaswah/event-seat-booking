import { execFileSync } from 'node:child_process';
import type { HoldResponse } from '@seat-booking/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cancel, confirm, countBy, hold, newUser } from '../support/api.js';
import { auditConsistency, createTestEvent, holdsOf, lockSection } from '../support/database.js';
import { API_INSTANCE_URLS, createPool, createRedis } from '../support/stack.js';

const pool = createPool();
const redis = createRedis();
let eventId: string;

beforeAll(async () => {
  eventId = await createTestEvent(pool);
});
afterAll(async () => {
  expect(await auditConsistency(pool, eventId)).toEqual([]);
  await pool.end();
  redis.disconnect();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Uses up `count` of the user's 10 requests, cancelling each hold so that R2 never interferes. */
async function useRequests(user: string, count: number, keyPrefix?: string) {
  const first: string[] = [];
  for (let i = 0; i < count; i++) {
    const result = await hold(eventId, user, [`E-1-${i + 1}`], {
      idempotencyKey: keyPrefix && `${keyPrefix}-${i}`,
    });
    expect(result.status, result.text).toBe(201);
    first.push(result.text);
    expect((await cancel(result.json<HoldResponse>().holdId, user)).status).toBe(204);
  }
  return first;
}

describe('stored responses', () => {
  it('answers 422 when a key is reused for a different body or a different operation', async () => {
    const user = newUser();
    const created = await hold(eventId, user, ['A-1-1'], { idempotencyKey: 'k' });
    expect(created.status).toBe(201);

    const otherBody = await hold(eventId, user, ['A-1-2'], { idempotencyKey: 'k' });
    expect([otherBody.status, otherBody.errorCode()]).toEqual([422, 'IDEMPOTENCY_KEY_REUSED']);
    const otherOperation = await confirm(created.json<HoldResponse>().holdId, user, {
      idempotencyKey: 'k',
    });
    expect([otherOperation.status, otherOperation.errorCode()]).toEqual([
      422,
      'IDEMPOTENCY_KEY_REUSED',
    ]);
    // Keys belong to one user: someone else may use the same key freely.
    expect((await hold(eventId, newUser(), ['A-1-3'], { idempotencyKey: 'k' })).status).toBe(201);
    expect(await holdsOf(pool, eventId, user)).toHaveLength(1);
  });

  it('replays a business error, without holding anything, even after the seat frees up', async () => {
    const blocker = newUser();
    const blocking = await hold(eventId, blocker, ['A-2-1']);
    const user = newUser();
    const refused = await hold(eventId, user, ['A-2-1', 'A-2-2'], { idempotencyKey: 'k' });
    expect([refused.status, refused.errorCode()]).toEqual([409, 'SEAT_UNAVAILABLE']);

    expect((await cancel(blocking.json<HoldResponse>().holdId, blocker)).status).toBe(204);
    const replay = await hold(eventId, user, ['A-2-1', 'A-2-2'], { idempotencyKey: 'k' });
    expect([replay.status, replay.text]).toEqual([refused.status, refused.text]);
    expect(await holdsOf(pool, eventId, user)).toEqual([]);

    expect((await hold(eventId, user, ['A-2-1', 'A-2-2'], { idempotencyKey: 'new' })).status).toBe(
      201,
    );
  });

  it('replays a validation error for the same body and refuses a corrected body', async () => {
    const user = newUser();
    const invalid = await hold(eventId, user, [], { idempotencyKey: 'k' });
    expect(invalid.status).toBe(400);
    expect((await hold(eventId, user, [], { idempotencyKey: 'k' })).text).toBe(invalid.text);
    expect((await hold(eventId, user, ['A-3-1'], { idempotencyKey: 'k' })).status).toBe(422);
  });

  it('ignores key order and whitespace in the body', async () => {
    const user = newUser();
    const first = await hold(eventId, user, ['A-4-1'], { idempotencyKey: 'k' });
    const response = await fetch(`${API_INSTANCE_URLS[1]}/events/${eventId}/holds`, {
      method: 'POST',
      headers: { 'X-User-Id': user, 'Idempotency-Key': 'k', 'Content-Type': 'application/json' },
      body: '{ "seatIds" : [ "A-4-1" ] }',
    });
    expect(await response.text()).toBe(first.text);
  });

  it('confirms once and replays the booking, also to concurrent duplicates', async () => {
    const user = newUser();
    const created = (await hold(eventId, user, ['B-1-1'])).json<HoldResponse>();
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        confirm(created.holdId, user, {
          idempotencyKey: 'confirm-key',
          baseUrl: API_INSTANCE_URLS[i % 2],
        }),
      ),
    );
    expect(new Set(results.map((r) => r.status))).toEqual(new Set([200]));
    expect(new Set(results.map((r) => r.text)).size).toBe(1);
    const again = await confirm(created.holdId, user, { idempotencyKey: 'confirm-key' });
    expect(again.text).toBe(results[0]!.text);
    // Without the key, a second confirm is a new request, and the hold is no longer active.
    expect((await confirm(created.holdId, user)).errorCode()).toBe('HOLD_NOT_ACTIVE');
    const { rows } = await pool.query('SELECT 1 FROM bookings WHERE hold_id = $1', [
      created.holdId,
    ]);
    expect(rows).toHaveLength(1);
  });

  it('replays the hold when the first response was lost on the way to the client', async () => {
    const user = newUser();
    const lock = await lockSection(pool, eventId, 'C');
    const abort = new AbortController();
    const lost = hold(eventId, user, ['C-1-1'], { idempotencyKey: 'k', signal: abort.signal });
    await sleep(300);
    abort.abort();
    await expect(lost).rejects.toThrow();
    await lock.release();

    // The server finished the request after the client had gone.
    await sleep(300);
    const retried = await hold(eventId, user, ['C-1-1'], { idempotencyKey: 'k' });
    expect(retried.status).toBe(201);
    const holds = await holdsOf(pool, eventId, user);
    expect(holds).toEqual([{ id: retried.json<HoldResponse>().holdId, status: 'active' }]);
  });
});

describe('R8 together with R9', () => {
  it('replays a stored response over the limit, but refuses anything new', async () => {
    const user = newUser();
    const firstResponses = await useRequests(user, 10, 'k');

    const replay = await hold(eventId, user, ['E-1-1'], { idempotencyKey: 'k-0' });
    expect([replay.status, replay.text]).toEqual([201, firstResponses[0]]);

    const fresh = await hold(eventId, user, ['E-2-1'], { idempotencyKey: 'k-new' });
    expect([fresh.status, fresh.errorCode()]).toEqual([429, 'RATE_LIMITED']);
    const reused = await hold(eventId, user, ['E-2-1'], { idempotencyKey: 'k-0' });
    expect([reused.status, reused.errorCode()]).toEqual([429, 'RATE_LIMITED']);
    expect(await holdsOf(pool, eventId, user)).toHaveLength(10);

    // The refused key was not stored, so it is still free once the window allows it.
    const { rows } = await pool.query(
      'SELECT 1 FROM idempotency_keys WHERE user_id = $1 AND key = $2',
      [user, 'k-new'],
    );
    expect(rows).toEqual([]);
  });

  it('counts a replay as a request', async () => {
    const user = newUser();
    await useRequests(user, 9, 'k');
    expect((await hold(eventId, user, ['E-1-1'], { idempotencyKey: 'k-0' })).status).toBe(201);
    expect((await hold(eventId, user, ['E-3-1'])).status).toBe(429);
  });

  it('never limits confirm, cancel or reads', async () => {
    const user = newUser();
    await useRequests(user, 10);
    expect((await hold(eventId, user, ['E-3-2'])).status).toBe(429);
    expect((await hold(eventId, newUser('other'), ['E-3-2'])).status).toBe(201);
    const { rows } = await pool.query<{ id: string }>(
      `SELECT id FROM holds WHERE event_id = $1 AND user_id = $2 LIMIT 1`,
      [eventId, user],
    );
    expect((await cancel(rows[0]!.id, user)).errorCode()).toBe('HOLD_NOT_ACTIVE');
    expect((await confirm(rows[0]!.id, user)).errorCode()).toBe('HOLD_NOT_ACTIVE');
  });

  it('counts one HTTP request once, even when its transaction is retried', async () => {
    const user = newUser();
    const since = new Date().toISOString();
    // Longer than the 2-second lock timeout: the first attempt times out and is retried.
    const lock = await lockSection(pool, eventId, 'D');
    const holding = hold(eventId, user, ['D-1-1'], { baseUrl: API_INSTANCE_URLS[0] });
    await sleep(2_600);
    await lock.release();

    expect((await holding).status).toBe(201);
    const logs = execFileSync('docker', ['compose', 'logs', 'api-1', '--since', since], {
      cwd: '..',
      encoding: 'utf8',
    });
    expect(logs).toContain('Retrying transaction after a lock timeout');
    expect(await redis.zcard(`rate-limit:holds:${user}`)).toBe(1);
    expect(countBy(await holdsOf(pool, eventId, user), (h) => h.status)).toEqual({ active: 1 });
  });
});

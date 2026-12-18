import { execFileSync } from 'node:child_process';
import type { HoldResponse } from '@seat-booking/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, cancel, confirm, countBy, hold, newUser, type ApiResult } from '../support/api.js';
import {
  auditConsistency,
  createTestEvent,
  disposeTestData,
  holdsOf,
  lockSection,
} from '../support/database.js';
import { API_INSTANCE_URLS, createPool, createRedis } from '../support/stack.js';

const pool = createPool();
const redis = createRedis();
let eventId: string;

beforeAll(async () => {
  eventId = await createTestEvent(pool);
});
afterAll(async () => {
  expect(await auditConsistency(pool, eventId)).toEqual([]);
  await disposeTestData(pool);
  await pool.end();
  redis.disconnect();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check: () => Promise<boolean>, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for the database');
    await sleep(50);
  }
}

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

    // The server finishes the request after the client has gone. Wait until its transaction has
    // committed the hold and the stored response together, so the retry below can only replay.
    let stored: { status_code: number; response_body: string } | undefined;
    await waitFor(async () => {
      const { rows } = await pool.query<{ status_code: number; response_body: string }>(
        'SELECT status_code, response_body FROM idempotency_keys WHERE user_id = $1 AND key = $2',
        [user, 'k'],
      );
      stored = rows[0]?.status_code ? rows[0] : undefined;
      return stored !== undefined;
    });
    const original = await holdsOf(pool, eventId, user);
    expect(original).toHaveLength(1);
    expect(stored!.status_code).toBe(201);
    expect(JSON.parse(stored!.response_body)).toMatchObject({ holdId: original[0]!.id });

    const retried = await hold(eventId, user, ['C-1-1'], { idempotencyKey: 'k' });
    expect([retried.status, retried.text]).toEqual([201, stored!.response_body]);
    expect(await holdsOf(pool, eventId, user)).toEqual(original);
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
    for (const path of [
      `/events/${eventId}`,
      `/events/${eventId}/seats`,
      `/me?eventId=${eventId}`,
    ]) {
      for (const baseUrl of API_INSTANCE_URLS) {
        const read = await call(path, { user, baseUrl });
        expect([path, read.status]).toEqual([path, 200]);
      }
    }
    expect(await redis.zcard(`rate-limit:holds:${user}`)).toBe(10);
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

describe('R9 for confirm: the body is part of the request', () => {
  async function activeHold(seatId: string) {
    const user = newUser();
    const created = await hold(eventId, user, [seatId]);
    expect(created.status, created.text).toBe(201);
    return { user, holdId: created.json<HoldResponse>().holdId };
  }

  async function bookingsOf(holdId: string) {
    const { rows } = await pool.query<{ id: string }>(
      'SELECT id FROM bookings WHERE hold_id = $1',
      [holdId],
    );
    return rows;
  }

  it('replays the same body and answers 422 to a different one', async () => {
    const { user, holdId } = await activeHold('B-2-1');
    const first = await confirm(holdId, user, { idempotencyKey: 'c', body: { note: 'first' } });
    expect(first.status, first.text).toBe(200);

    const same = await confirm(holdId, user, { idempotencyKey: 'c', body: { note: 'first' } });
    expect([same.status, same.text]).toEqual([200, first.text]);
    for (const other of [{ note: 'second' }, undefined]) {
      const different = await confirm(holdId, user, { idempotencyKey: 'c', body: other });
      expect([different.status, different.errorCode()]).toEqual([422, 'IDEMPOTENCY_KEY_REUSED']);
    }
    expect(await bookingsOf(holdId)).toHaveLength(1);
  });

  it('treats no body, an empty JSON body and {} as the same bodyless confirm', async () => {
    const { user, holdId } = await activeHold('B-2-2');
    const first = await confirm(holdId, user, { idempotencyKey: 'c' });
    expect(first.status, first.text).toBe(200);

    const path = `/holds/${holdId}/confirm`;
    const repeats = [
      await confirm(holdId, user, { idempotencyKey: 'c', baseUrl: API_INSTANCE_URLS[1] }),
      await call(path, { method: 'POST', user, idempotencyKey: 'c', rawBody: '' }),
      await confirm(holdId, user, { idempotencyKey: 'c', body: {} }),
    ];
    for (const repeat of repeats) expect([repeat.status, repeat.text]).toEqual([200, first.text]);

    const withData = await confirm(holdId, user, { idempotencyKey: 'c', body: { note: 'x' } });
    expect([withData.status, withData.errorCode()]).toEqual([422, 'IDEMPOTENCY_KEY_REUSED']);
    expect(await bookingsOf(holdId)).toHaveLength(1);
  });

  it('answers concurrent repeats on both instances identically, with one booking', async () => {
    const { user, holdId } = await activeHold('B-2-3');
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        confirm(holdId, user, {
          idempotencyKey: 'c',
          body: { note: 'same' },
          baseUrl: API_INSTANCE_URLS[i % 2],
        }),
      ),
    );
    expect(countBy(results, (r) => r.status)).toEqual({ 200: 8 });
    expect(new Set(results.map((r) => r.text)).size).toBe(1);
    expect(new Set(results.map((r) => r.instance))).toEqual(new Set(['api-1', 'api-2']));
    expect(await bookingsOf(holdId)).toHaveLength(1);
  });

  it('lets exactly one body win when two bodies race under one key', async () => {
    const { user, holdId } = await activeHold('B-2-4');
    const notes = Array.from({ length: 8 }, (_, i) => (i % 2 === 0 ? 'a' : 'b'));
    const results = await Promise.all(
      notes.map((note, i) =>
        confirm(holdId, user, {
          idempotencyKey: 'c',
          body: { note },
          baseUrl: API_INSTANCE_URLS[Math.floor(i / 2) % 2],
        }),
      ),
    );
    const groups = ['a', 'b'].map((note) => results.filter((_, i) => notes[i] === note));
    const won = groups.filter((group) => group.every((r) => r.status === 200));
    const refused = groups.filter((group) =>
      group.every((r) => r.status === 422 && r.errorCode() === 'IDEMPOTENCY_KEY_REUSED'),
    );
    expect([won.length, refused.length]).toEqual([1, 1]);
    expect(new Set(won[0]!.map((r) => r.text)).size).toBe(1);
    expect(await bookingsOf(holdId)).toHaveLength(1);
  });
});

describe('when every transaction attempt runs out of lock time', () => {
  const recentLogs = (since: string) =>
    execFileSync('docker', ['compose', 'logs', 'api-1', '--since', since], {
      cwd: '..',
      encoding: 'utf8',
    });

  /** Sends the request to api-1 while section D stays locked, then releases the lock. */
  async function whileSectionLocked(request: () => Promise<ApiResult>) {
    const lock = await lockSection(pool, eventId, 'D');
    try {
      return await request();
    } finally {
      await lock.release();
    }
  }

  function expectRetryableRefusal(result: ApiResult) {
    expect([result.status, result.errorCode()]).toEqual([503, 'SERVICE_UNAVAILABLE']);
    expect(result.headers.get('retry-after')).toBe('2');
    // Nothing about PostgreSQL reaches the client.
    expect(result.text).not.toMatch(/55P03|lock|postgres|statement|timeout/i);
  }

  it('answers a hold with 503 and Retry-After, and leaves no hold, claim or key', async () => {
    const user = newUser();
    const since = new Date().toISOString();
    const started = Date.now();
    const result = await whileSectionLocked(() =>
      hold(eventId, user, ['D-5-1'], { idempotencyKey: 'busy', baseUrl: API_INSTANCE_URLS[0] }),
    );
    expectRetryableRefusal(result);
    // Three attempts, each waiting out the 2-second lock timeout.
    expect(Date.now() - started).toBeGreaterThanOrEqual(6_000);

    expect(await holdsOf(pool, eventId, user)).toEqual([]);
    const claims = await pool.query(
      `SELECT 1 FROM hold_seats WHERE event_id = $1 AND seat_id = 'D-5-1'`,
      [eventId],
    );
    expect(claims.rows).toEqual([]);
    const keys = await pool.query('SELECT 1 FROM idempotency_keys WHERE user_id = $1', [user]);
    expect(keys.rows).toEqual([]);
    const logs = recentLogs(since);
    expect(logs).toContain(
      'Transaction gave up after 3 attempts, the last one ended by a lock timeout',
    );
    expect(logs).toContain('PostgreSQL 55P03');

    // The key was never stored, so the same request succeeds once the section is free.
    const retried = await hold(eventId, user, ['D-5-1'], { idempotencyKey: 'busy' });
    expect(retried.status, retried.text).toBe(201);
  });

  it('answers a confirm with 503, and leaves no booking or key; the hold stays active', async () => {
    const user = newUser();
    const created = await hold(eventId, user, ['D-6-1']);
    const { holdId } = created.json<HoldResponse>();
    const result = await whileSectionLocked(() =>
      confirm(holdId, user, { idempotencyKey: 'busy', baseUrl: API_INSTANCE_URLS[0] }),
    );
    expectRetryableRefusal(result);

    const bookings = await pool.query('SELECT 1 FROM bookings WHERE hold_id = $1', [holdId]);
    expect(bookings.rows).toEqual([]);
    expect(await holdsOf(pool, eventId, user)).toEqual([{ id: holdId, status: 'active' }]);
    const keys = await pool.query('SELECT 1 FROM idempotency_keys WHERE user_id = $1', [user]);
    expect(keys.rows).toEqual([]);

    const retried = await confirm(holdId, user, { idempotencyKey: 'busy' });
    expect(retried.status, retried.text).toBe(200);
  });
});

describe('R8 counts hold requests that fail before reaching the hold logic', () => {
  const holdsPath = () => `/events/${eventId}/holds`;
  const malformedJson = (user: string) =>
    call(holdsPath(), { method: 'POST', user, rawBody: '{"seatIds": [' });
  const malformedEventId = (user: string) => hold('not-a-uuid', user, ['E-4-1']);
  const malformedKey = (user: string) =>
    hold(eventId, user, ['E-4-1'], { idempotencyKey: 'has spaces' });

  it('counts malformed JSON, a malformed event id and a malformed key', async () => {
    const user = newUser();
    const answers = [
      await malformedJson(user),
      await malformedEventId(user),
      await malformedKey(user),
    ];
    expect(answers.map((r) => [r.status, r.errorCode()])).toEqual([
      [400, 'INVALID_REQUEST'],
      [404, 'EVENT_NOT_FOUND'],
      [400, 'INVALID_REQUEST'],
    ]);
    expect(await redis.zcard(`rate-limit:holds:${user}`)).toBe(3);

    await useRequests(user, 7);
    for (const send of [malformedJson, malformedEventId, malformedKey]) {
      const refused = await send(user);
      expect([refused.status, refused.errorCode()]).toEqual([429, 'RATE_LIMITED']);
      expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    }
    expect(await redis.zcard(`rate-limit:holds:${user}`)).toBe(10);
  });

  it('cannot count a request that names no valid user, and answers it 400', async () => {
    for (const header of [undefined, '   ', 'é']) {
      const response = await fetch(`${API_INSTANCE_URLS[0]}${holdsPath()}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(header === undefined ? {} : { 'X-User-Id': header }),
        },
        body: '{"seatIds": [',
      });
      expect(response.status).toBe(400);
    }
  });
});

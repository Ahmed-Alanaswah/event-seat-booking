import type {
  BookingResponse,
  HoldResponse,
  MeResponse,
  SeatResponse,
} from '@seat-booking/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, cancel, confirm, countBy, hold, newUser, testUser } from '../support/api.js';
import {
  ageHold,
  auditConsistency,
  createTestEvent,
  disposeTestData,
  holdsOf,
  lockSection,
  seatsOf,
} from '../support/database.js';
import { withWorkersStopped } from '../support/scenario.js';
import { createPool } from '../support/stack.js';
import { waitFor } from '../support/wait.js';

// Matchers typed as unknown: expect.any() returns any, which the lint rules refuse.
const anyString: unknown = expect.any(String);
const isoTimestamp: unknown = expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);

const pool = createPool();
let eventId: string;

beforeAll(async () => {
  eventId = await createTestEvent(pool);
});
afterAll(async () => {
  expect(await auditConsistency(pool, eventId)).toEqual([]);
  await disposeTestData(pool);
  await pool.end();
});

async function holdOk(user: string, seatIds: string[]): Promise<HoldResponse> {
  const result = await hold(eventId, user, seatIds);
  expect(result.status, result.text).toBe(201);
  return result.json<HoldResponse>();
}

const seatMap = async (user: string) =>
  (await call(`/events/${eventId}/seats`, { user })).json<SeatResponse[]>();
const statusOf = async (user: string, seatId: string) =>
  (await seatMap(user)).find((seat) => seat.seatId === seatId)?.status;
const me = async (user: string) =>
  (await call(`/me?eventId=${eventId}`, { user })).json<MeResponse>();

describe('reading', () => {
  it('describes the event', async () => {
    const result = await call(`/events/${eventId}`, { user: newUser() });
    expect(result.status).toBe(200);
    expect(result.json()).toEqual({
      id: eventId,
      name: 'Integration test',
      startsAt: isoTimestamp,
      timezone: 'Asia/Amman',
      sections: ['A', 'B', 'C', 'D', 'E'],
    });
  });

  it('lists all 500 seats in order, with their statuses', async () => {
    const seats = await seatMap(newUser());
    expect(seats).toHaveLength(500);
    expect(seats[0]).toEqual({ seatId: 'A-1-1', section: 'A', row: 1, number: 1, status: 'free' });
    expect(seats[499]?.seatId).toBe('E-10-10');
  });

  it.each([
    ['an unknown event', '00000000-0000-4000-8000-000000000000'],
    ['a malformed event id', 'not-an-id'],
  ])('answers 404 EVENT_NOT_FOUND for %s', async (_case, id) => {
    const user = newUser();
    for (const result of [
      await call(`/events/${id}`, { user }),
      await call(`/events/${id}/seats`, { user }),
      await hold(id, user, ['A-1-1']),
    ]) {
      expect(result.status).toBe(404);
      expect(result.errorCode()).toBe('EVENT_NOT_FOUND');
    }
  });
});

describe('X-User-Id', () => {
  it.each([
    ['missing', undefined],
    ['blank', '   '],
    ['51 characters long', 'x'.repeat(51)],
    ['not valid UTF-8', '\u00e9'],
  ])('answers 400 when it is %s', async (_case, header) => {
    const response = await fetch(`http://localhost:8080/events/${eventId}`, {
      headers: header === undefined ? {} : { 'X-User-Id': header },
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'INVALID_REQUEST',
    );
  });

  it('accepts an Arabic name of 50 characters, as the same user across requests', async () => {
    const user = 'ل'.repeat(45) + newUser('').slice(1, 6);
    expect([...user]).toHaveLength(50);
    const created = await holdOk(user, ['A-9-1']);
    expect(await statusOf(user, 'A-9-1')).toBe('mine');
    expect((await me(user)).activeHold?.holdId).toBe(created.holdId);
    expect((await confirm(created.holdId, user)).status).toBe(200);
  });

  it('never mixes up "a b" and "a%20b"', async () => {
    const suffix = newUser('');
    const spaced = `a b${suffix}`;
    const escaped = `a%20b${suffix}`;
    await holdOk(spaced, ['A-9-2']);
    expect(await statusOf(spaced, 'A-9-2')).toBe('mine');
    expect(await statusOf(escaped, 'A-9-2')).toBe('held');
    expect((await me(escaped)).activeHold).toBeNull();
  });
});

describe('X-User-Id identity policy', () => {
  /** The name's UTF-8 bytes as header characters, as curl sends them. */
  const rawUtf8 = (name: string) => Buffer.from(name, 'utf8').toString('latin1');

  async function expectSeparateUsers(owner: string, other: string, seatId: string) {
    const created = await holdOk(owner, [seatId]);
    expect(await statusOf(owner, seatId)).toBe('mine');
    expect(await statusOf(other, seatId)).toBe('held');
    expect((await me(other)).activeHold?.holdId).not.toBe(created.holdId);
    expect((await confirm(created.holdId, other)).errorCode()).toBe('HOLD_NOT_FOUND');
    expect((await cancel(created.holdId, other)).errorCode()).toBe('HOLD_NOT_FOUND');
    expect((await me(owner)).activeHold?.holdId).toBe(created.holdId);
  }

  it('keeps canonically equivalent but different names apart', async () => {
    const suffix = newUser('');
    const composed = testUser(`Jos\u00e9${suffix}`);
    const decomposed = testUser(`Jose\u0301${suffix}`);
    expect(composed.normalize('NFC')).toBe(decomposed.normalize('NFC'));
    await expectSeparateUsers(composed, decomposed, 'A-9-3');
    await expectSeparateUsers(decomposed, composed, 'A-9-4');
  });

  it('never confuses a name with its UTF-8 bytes read as Latin-1', async () => {
    const suffix = newUser('');
    const name = testUser(`Jos\u00e9${suffix}`);
    const lookalike = testUser(rawUtf8(name));
    expect(lookalike).not.toBe(name);
    await expectSeparateUsers(name, lookalike, 'A-9-5');
  });

  it('refuses Unicode whitespace around a name instead of trimming it into another user', async () => {
    const user = newUser();
    for (const header of [`${user}\u00a0`, `\u3000${user}`, `${user}\u2003`]) {
      const response = await fetch(`http://localhost:8080/me?eventId=${eventId}`, {
        headers: { 'X-User-Id': rawUtf8(header) },
      });
      const body = (await response.json()) as { error: { code: string; message: string } };
      expect([response.status, body.error.code]).toEqual([400, 'INVALID_REQUEST']);
      expect(body.error.message).toContain('whitespace');
    }
    // Spaces and tabs are removed by HTTP itself, so these are the same user, as in a browser.
    const created = await holdOk(user, ['A-9-6']);
    const padded = await fetch(`http://localhost:8080/me?eventId=${eventId}`, {
      headers: { 'X-User-Id': ` \t${user}\t ` },
    });
    expect(((await padded.json()) as MeResponse).activeHold?.holdId).toBe(created.holdId);
  });

  it('allows exactly 50 code points, also when each takes 4 bytes', async () => {
    const suffix = newUser('').slice(1, 6);
    const longest = testUser('\u{1F3AB}'.repeat(45) + suffix);
    expect([...longest]).toHaveLength(50);
    await holdOk(longest, ['A-9-7']);
    expect(await statusOf(longest, 'A-9-7')).toBe('mine');
    const tooLong = await fetch(`http://localhost:8080/me?eventId=${eventId}`, {
      headers: { 'X-User-Id': rawUtf8(longest + 'x') },
    });
    expect(tooLong.status).toBe(400);
  });
});

describe('hold request validation', () => {
  it.each([
    ['no seats', { seatIds: [] }],
    ['seven seats', { seatIds: [1, 2, 3, 4, 5, 6, 7].map((n) => `A-8-${n}`) }],
    ['a repeated seat', { seatIds: ['A-8-1', 'A-8-1'] }],
    ['an unknown seat id', { seatIds: ['F-1-1'] }],
    ['an out-of-range row', { seatIds: ['A-11-1'] }],
    ['seatIds that is not a list', { seatIds: 'A-8-1' }],
    ['no body', undefined],
  ])('answers 400 INVALID_REQUEST for %s, and holds nothing', async (_case, body) => {
    const user = newUser();
    const result = await call(`/events/${eventId}/holds`, { method: 'POST', user, body });
    expect(result.status).toBe(400);
    expect(result.errorCode()).toBe('INVALID_REQUEST');
    expect(await holdsOf(pool, eventId, user)).toEqual([]);
  });
});

describe('R1 and R3: atomic holds', () => {
  it('holds seats in several sections at once, then books them', async () => {
    const user = newUser();
    const seatIds = ['A-2-1', 'C-5-5', 'E-10-10'];
    const created = await holdOk(user, seatIds);
    expect(created).toEqual({
      holdId: anyString,
      seatIds,
      status: 'active',
      expiresAt: anyString,
    });
    const booked = await confirm(created.holdId, user);
    expect(booked.status).toBe(200);
    expect(booked.json<BookingResponse>()).toEqual({ bookingId: anyString, seatIds });
    expect(await statusOf(user, 'C-5-5')).toBe('booked');
    expect((await me(user)).bookings).toEqual([booked.json()]);
  });

  it('holds nothing when one requested seat is taken, and names that seat', async () => {
    await holdOk(newUser(), ['B-2-2']);
    const user = newUser();
    const result = await hold(eventId, user, ['B-2-1', 'B-2-2', 'D-2-2']);
    expect(result.status).toBe(409);
    expect(result.json()).toEqual({
      error: { code: 'SEAT_UNAVAILABLE', message: anyString, unavailable: ['B-2-2'] },
    });
    expect((await seatsOf(pool, eventId, ['B-2-1', 'D-2-2'])).map((s) => s.status)).toEqual([
      'free',
      'free',
    ]);
    expect(await holdsOf(pool, eventId, user)).toEqual([]);
  });

  it('never splits a seat when overlapping multi-section requests race', async () => {
    const pool8 = ['A-3-1', 'A-3-2', 'A-3-3', 'A-3-4', 'B-3-1', 'B-3-2', 'B-3-3', 'B-3-4'];
    const requests = Array.from({ length: 40 }, (_, i) => ({
      user: newUser('overlap'),
      seatIds: [pool8[i % 8]!, pool8[(i + 3) % 8]!, pool8[(i + 5) % 8]!],
    }));
    const results = await Promise.all(requests.map((r) => hold(eventId, r.user, r.seatIds)));

    const winners = requests.filter((_, i) => results[i]!.status === 201);
    const claimed = winners.flatMap((winner) => winner.seatIds);
    expect(winners.length).toBeGreaterThan(0);
    expect(new Set(claimed).size).toBe(claimed.length);
    results.forEach((result, i) => {
      if (result.status === 201) return;
      expect(result.status).toBe(409);
      const { unavailable } = result.json<{ error: { unavailable: string[] } }>().error;
      expect(unavailable.length).toBeGreaterThan(0);
      expect(requests[i]!.seatIds).toEqual(expect.arrayContaining(unavailable));
    });
    for (const winner of winners) {
      const seats = await seatsOf(pool, eventId, winner.seatIds);
      const holdId = (await holdsOf(pool, eventId, winner.user))[0]?.id;
      expect(seats.every((seat) => seat.status === 'held' && seat.hold_id === holdId)).toBe(true);
    }
  });
});

describe('R2: one active hold per user', () => {
  it('refuses a second hold, even when both requests race for different sections', async () => {
    for (let round = 0; round < 10; round++) {
      const user = newUser('same-user');
      const results = await Promise.all([
        hold(eventId, user, [`A-4-${round + 1}`]),
        hold(eventId, user, [`E-4-${round + 1}`]),
      ]);
      expect(countBy(results, (r) => r.status)).toEqual({ 201: 1, 409: 1 });
      expect(results.find((r) => r.status === 409)?.errorCode()).toBe('ACTIVE_HOLD_EXISTS');
      expect(await holdsOf(pool, eventId, user)).toHaveLength(1);
    }
  });
});

describe('rejecting a hold without waiting for section locks', () => {
  // Well below the 2-second lock timeout: an answer this fast did not wait for the lock.
  const FAST_MS = 1_000;

  async function timed<T>(request: Promise<T>): Promise<[T, number]> {
    const start = performance.now();
    const result = await request;
    return [result, performance.now() - start];
  }

  it('answers SEAT_UNAVAILABLE at once while the sections are locked', async () => {
    await holdOk(newUser(), ['D-10-1']);
    const lockA = await lockSection(pool, eventId, 'A');
    const lockD = await lockSection(pool, eventId, 'D');
    try {
      const [result, ms] = await timed(
        hold(eventId, newUser(), ['A-10-1', 'D-10-1'], { idempotencyKey: crypto.randomUUID() }),
      );
      expect(result.json()).toEqual({
        error: { code: 'SEAT_UNAVAILABLE', message: anyString, unavailable: ['D-10-1'] },
      });
      expect(ms).toBeLessThan(FAST_MS);
    } finally {
      await lockD.release();
      await lockA.release();
    }
    expect((await seatsOf(pool, eventId, ['A-10-1'])).map((s) => s.status)).toEqual(['free']);
  });

  it('answers ACTIVE_HOLD_EXISTS at once, before looking at the seats', async () => {
    const user = newUser();
    await holdOk(user, ['E-10-1']);
    await holdOk(newUser(), ['B-10-2']);
    const lock = await lockSection(pool, eventId, 'B');
    try {
      const [result, ms] = await timed(hold(eventId, user, ['B-10-1', 'B-10-2']));
      expect([result.status, result.errorCode()]).toEqual([409, 'ACTIVE_HOLD_EXISTS']);
      expect(ms).toBeLessThan(FAST_MS);
    } finally {
      await lock.release();
    }
  });

  it('still waits for the locks when the seats are free, then holds them', async () => {
    const lock = await lockSection(pool, eventId, 'D');
    let settled = false;
    const pending = hold(eventId, newUser(), ['D-10-2']).finally(() => (settled = true));
    try {
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(settled).toBe(false);
    } finally {
      await lock.release();
    }
    expect((await pending).status).toBe(201);
  });

  it('replays an early rejection stored under its key', async () => {
    await holdOk(newUser(), ['C-10-1']);
    const user = newUser();
    const key = crypto.randomUUID();
    const first = await hold(eventId, user, ['C-10-1'], { idempotencyKey: key });
    const again = await hold(eventId, user, ['C-10-1'], { idempotencyKey: key });
    expect(first.status).toBe(409);
    expect([again.status, again.text]).toEqual([first.status, first.text]);
    expect(await holdsOf(pool, eventId, user)).toEqual([]);
  });
});

describe('R4 and R5: expiry decided by the database clock', () => {
  it('refuses to confirm or cancel an expired hold that no worker has processed yet', async () => {
    const user = newUser();
    const created = await holdOk(user, ['A-5-1', 'A-5-2']);
    // With the workers stopped, the overdue hold stays unprocessed for as long as the test needs.
    await withWorkersStopped(pool, async () => {
      await ageHold(pool, created.holdId, '10 minutes');

      const confirmed = await confirm(created.holdId, user);
      expect([confirmed.status, confirmed.errorCode()]).toEqual([409, 'HOLD_EXPIRED']);
      const cancelled = await cancel(created.holdId, user);
      expect([cancelled.status, cancelled.errorCode()]).toEqual([409, 'HOLD_NOT_ACTIVE']);

      // Not processed yet: the seats stay unavailable, even to their former holder.
      expect(await statusOf(user, 'A-5-1')).toBe('held');
      expect(await statusOf(newUser(), 'A-5-1')).toBe('held');
      expect((await me(user)).activeHold).toBeNull();
      const other = await hold(eventId, newUser(), ['A-5-1']);
      expect(other.errorCode()).toBe('SEAT_UNAVAILABLE');
    });

    // Then a worker expires it and both seats go back on sale.
    await waitFor(async () => (await statusOf(newUser(), 'A-5-2')) === 'free', 'expiry');
    expect(await holdsOf(pool, eventId, user)).toEqual([{ id: created.holdId, status: 'expired' }]);
    expect(await statusOf(newUser(), 'A-5-1')).toBe('free');
  });

  it('lets the user hold again, expiring their overdue hold first', async () => {
    const user = newUser();
    const first = await holdOk(user, ['A-6-1', 'C-6-1']);
    await ageHold(pool, first.holdId, '10 minutes 1 second');

    // The same seats again: possible only because the old hold was expired and released.
    const second = await holdOk(user, ['A-6-1', 'C-6-1']);
    expect(await holdsOf(pool, eventId, user)).toEqual([
      { id: first.holdId, status: 'expired' },
      { id: second.holdId, status: 'active' },
    ]);
  });

  it('refuses a confirm that waited for a lock until after the deadline', async () => {
    const user = newUser();
    const created = await holdOk(user, ['B-6-1']);
    await withWorkersStopped(pool, async () => {
      await ageHold(pool, created.holdId, '9 minutes 59 seconds');

      const lock = await lockSection(pool, eventId, 'B');
      const confirming = confirm(created.holdId, user);
      await new Promise((resolve) => setTimeout(resolve, 1_600));
      await lock.release();

      const result = await confirming;
      expect([result.status, result.errorCode()]).toEqual([409, 'HOLD_EXPIRED']);
      // The refused confirm does not end the hold itself.
      expect((await holdsOf(pool, eventId, user))[0]?.status).toBe('active');
    });

    // Expiry is the workers' job.
    await waitFor(
      async () => (await holdsOf(pool, eventId, user))[0]?.status === 'expired',
      'expiry',
    );
  });

  it('confirms after the same lock wait when the deadline is still ahead', async () => {
    const user = newUser();
    const created = await holdOk(user, ['B-6-2']);
    const lock = await lockSection(pool, eventId, 'B');
    const confirming = confirm(created.holdId, user);
    await new Promise((resolve) => setTimeout(resolve, 1_600));
    await lock.release();
    expect((await confirming).status).toBe(200);
  });
});

describe('R5 and R6: confirm and cancel', () => {
  it('books exactly once when ten confirms race', async () => {
    const user = newUser();
    const created = await holdOk(user, ['C-7-1']);
    const results = await Promise.all(
      Array.from({ length: 10 }, () => confirm(created.holdId, user)),
    );
    expect(countBy(results, (r) => r.status)).toEqual({ 200: 1, 409: 9 });
    expect(new Set(results.filter((r) => r.status === 409).map((r) => r.errorCode()))).toEqual(
      new Set(['HOLD_NOT_ACTIVE']),
    );
    const { rows } = await pool.query('SELECT 1 FROM bookings WHERE hold_id = $1', [
      created.holdId,
    ]);
    expect(rows).toHaveLength(1);
  });

  it('lets exactly one of confirm and cancel win, and leaves a consistent result', async () => {
    const outcomes: Record<string, number> = {};
    for (let round = 0; round < 20; round++) {
      const user = newUser('race');
      const seatId = `${round < 10 ? 'D' : 'E'}-7-${(round % 10) + 1}`;
      const created = await holdOk(user, [seatId]);
      const [confirmed, cancelled] = await Promise.all([
        confirm(created.holdId, user),
        cancel(created.holdId, user),
      ]);
      const [seat] = await seatsOf(pool, eventId, [seatId]);
      if (confirmed.status === 200) {
        expect([cancelled.status, cancelled.errorCode()]).toEqual([409, 'HOLD_NOT_ACTIVE']);
        expect(seat?.status).toBe('booked');
        outcomes.confirmed = (outcomes.confirmed ?? 0) + 1;
      } else {
        expect(cancelled.status).toBe(204);
        expect([confirmed.status, confirmed.errorCode()]).toEqual([409, 'HOLD_NOT_ACTIVE']);
        expect(seat).toMatchObject({ status: 'free', hold_id: null });
        outcomes.cancelled = (outcomes.cancelled ?? 0) + 1;
      }
    }
    console.log('Confirm versus cancel, winners over 20 rounds:', outcomes);
  });

  it('releases cancelled seats at once', async () => {
    const user = newUser();
    const created = await holdOk(user, ['C-8-1', 'C-8-2']);
    expect((await cancel(created.holdId, user)).status).toBe(204);
    expect(await statusOf(newUser(), 'C-8-1')).toBe('free');
    await holdOk(newUser(), ['C-8-1', 'C-8-2']);
  });

  it("treats someone else's hold, and malformed ids, as not found", async () => {
    const owner = newUser();
    const created = await holdOk(owner, ['C-9-1']);
    for (const result of [
      await confirm(created.holdId, newUser('intruder')),
      await cancel(created.holdId, newUser('intruder')),
      await confirm('not-a-hold', owner),
      await cancel('00000000-0000-4000-8000-000000000000', owner),
    ]) {
      expect([result.status, result.errorCode()]).toEqual([404, 'HOLD_NOT_FOUND']);
    }
    expect((await holdsOf(pool, eventId, owner))[0]?.status).toBe('active');
  });
});

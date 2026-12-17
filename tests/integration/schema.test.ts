import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPool } from '../support/stack.js';

/**
 * Tries to write impossible states straight into PostgreSQL, as faulty application code might.
 * Every test runs in a transaction that is rolled back, so nothing is left behind.
 */
const pool = createPool();
let db: PoolClient;
let eventId: string;

beforeEach(async () => {
  db = await pool.connect();
  await db.query('BEGIN');
  eventId = await createEvent();
});
afterEach(async () => {
  await db.query('ROLLBACK');
  db.release();
});
afterAll(() => pool.end());

async function createEvent(): Promise<string> {
  const id = randomUUID();
  await db.query(
    `INSERT INTO events (id, name, starts_at, timezone) VALUES ($1, 'Test', now(), 'UTC')`,
    [id],
  );
  await db.query(`INSERT INTO sections (event_id, code) VALUES ($1, 'A'), ($1, 'B')`, [id]);
  await db.query(
    `INSERT INTO seats (event_id, section, row_no, seat_no)
     SELECT $1, 'A', 1, n FROM generate_series(1, 10) AS n`,
    [id],
  );
  return id;
}

interface HoldOptions {
  user?: string;
  entryId?: string;
  startedMinutesAgo?: number;
}

async function insertHold({ user = 'alice', entryId, startedMinutesAgo = 0 }: HoldOptions = {}) {
  const id = randomUUID();
  await db.query(
    `INSERT INTO holds (id, event_id, user_id, waitlist_entry_id, created_at, expires_at)
     SELECT $1, $2, $3, $4, at, at + interval '10 minutes'
     FROM (SELECT clock_timestamp() - make_interval(mins => $5) AS at) AS clock`,
    [id, eventId, user, entryId ?? null, startedMinutesAgo],
  );
  return id;
}

const claim = (holdId: string, seatId: string, position = 1, event = eventId) =>
  db.query(
    `INSERT INTO hold_seats (hold_id, event_id, seat_id, position) VALUES ($1, $2, $3, $4)`,
    [holdId, event, seatId, position],
  );

const setSeat = (seatId: string, status: string, holdId: string | null) =>
  db.query(`UPDATE seats SET status = $3, hold_id = $4 WHERE event_id = $1 AND seat_id = $2`, [
    eventId,
    seatId,
    status,
    holdId,
  ]);

const endHold = (holdId: string, status: string) =>
  db.query(`UPDATE holds SET status = $2, ended_at = clock_timestamp() WHERE id = $1`, [
    holdId,
    status,
  ]);

const book = (holdId: string, user = 'alice') =>
  db.query(`INSERT INTO bookings (id, hold_id, event_id, user_id) VALUES ($1, $2, $3, $4)`, [
    randomUUID(),
    holdId,
    eventId,
    user,
  ]);

async function joinWaitlist(user = 'alice') {
  const id = randomUUID();
  await db.query(
    `INSERT INTO waitlist_entries (id, event_id, section, user_id, seat_count)
     VALUES ($1, $2, 'A', $3, 1)`,
    [id, eventId, user],
  );
  return id;
}

/** A complete, valid hold on one seat. */
async function holdSeat(seatId: string, options: HoldOptions = {}) {
  const holdId = await insertHold(options);
  await claim(holdId, seatId);
  await setSeat(seatId, 'held', holdId);
  await commitChecks();
  return holdId;
}

/** Runs the checks that PostgreSQL would otherwise leave until COMMIT. */
async function commitChecks() {
  await db.query('SET CONSTRAINTS ALL IMMEDIATE');
  await db.query('SET CONSTRAINTS ALL DEFERRED');
}

const expectViolation = (action: Promise<unknown>, constraint: string) =>
  expect(action).rejects.toMatchObject({ constraint });

describe('valid life cycles are accepted', () => {
  it('hold, confirm, booking', async () => {
    const holdId = await holdSeat('A-1-1');
    await endHold(holdId, 'confirmed');
    await book(holdId);
    await setSeat('A-1-1', 'booked', holdId);
    await commitChecks();
    const { rows } = await db.query('SELECT is_open FROM hold_seats WHERE hold_id = $1', [holdId]);
    expect(rows).toEqual([{ is_open: true }]);
  });

  it('cancel, which closes the claim by itself and frees the seat for someone else', async () => {
    const holdId = await holdSeat('A-1-1');
    await endHold(holdId, 'cancelled');
    await setSeat('A-1-1', 'free', null);
    await commitChecks();
    const { rows } = await db.query('SELECT is_open FROM hold_seats WHERE hold_id = $1', [holdId]);
    expect(rows).toEqual([{ is_open: false }]);
    await holdSeat('A-1-1', { user: 'bob' });
  });

  it('waitlist offer', async () => {
    const entryId = await joinWaitlist();
    await db.query(`UPDATE waitlist_entries SET status = 'offered' WHERE id = $1`, [entryId]);
    await holdSeat('A-1-1', { entryId });
  });
});

describe('R1: one owner per seat', () => {
  it('rejects a second open claim on a held seat', async () => {
    await holdSeat('A-1-1');
    const other = await insertHold({ user: 'bob' });
    await expectViolation(claim(other, 'A-1-1'), 'hold_seats_one_open_claim');
  });

  it('rejects a second open claim on a booked seat', async () => {
    const holdId = await holdSeat('A-1-1');
    await endHold(holdId, 'confirmed');
    await book(holdId);
    await setSeat('A-1-1', 'booked', holdId);
    await commitChecks();
    const other = await insertHold({ user: 'bob' });
    await expectViolation(claim(other, 'A-1-1'), 'hold_seats_one_open_claim');
  });

  it('rejects a claim while the seat itself still says free', async () => {
    await claim(await insertHold(), 'A-1-1');
    await expectViolation(commitChecks(), 'hold_seats_open_claim_owns_seat');
  });

  it('rejects a seat that names a hold which never claimed it', async () => {
    const holdId = await holdSeat('A-1-1');
    await setSeat('A-1-2', 'held', holdId);
    await expectViolation(commitChecks(), 'seats_owner_has_claim');
  });
});

describe('seat status and hold status cannot disagree', () => {
  it.each([
    ['held', null],
    ['booked', null],
  ])('rejects a %s seat without an owner', async (status, holdId) => {
    await expectViolation(setSeat('A-1-1', status, holdId), 'seats_owned_when_taken');
  });

  it('rejects a free seat with an owner', async () => {
    const holdId = await holdSeat('A-1-1');
    await expectViolation(setSeat('A-1-1', 'free', holdId), 'seats_owned_when_taken');
  });

  it('rejects "booked" while the hold is only active', async () => {
    const holdId = await holdSeat('A-1-1');
    await setSeat('A-1-1', 'booked', holdId);
    await expectViolation(commitChecks(), 'seats_status_matches_hold');
  });

  it('rejects ending a hold without releasing its seats', async () => {
    const holdId = await holdSeat('A-1-1');
    await endHold(holdId, 'cancelled');
    await expect(commitChecks()).rejects.toMatchObject({ code: '23503', table: 'seats' });
  });

  it('rejects closing a claim while its hold is still active', async () => {
    const holdId = await holdSeat('A-1-1');
    await expectViolation(
      db.query('UPDATE hold_seats SET is_open = false WHERE hold_id = $1', [holdId]),
      'hold_seats_follow_hold',
    );
  });
});

describe('holds', () => {
  it('R2: rejects a second active hold for the same user', async () => {
    await insertHold();
    await expectViolation(insertHold(), 'holds_one_active_per_user');
  });

  it('R4: rejects a hold that does not last exactly 10 minutes', async () => {
    const insert = db.query(
      `INSERT INTO holds (id, event_id, user_id, created_at, expires_at)
       VALUES ($1, $2, 'alice', now(), now() + interval '10 minutes 1 second')`,
      [randomUUID(), eventId],
    );
    await expectViolation(insert, 'holds_last_ten_minutes');
  });

  it.each(['confirmed', 'cancelled'])('R5: rejects "%s" after the deadline', async (status) => {
    const holdId = await holdSeat('A-1-1', { startedMinutesAgo: 11 });
    await expectViolation(endHold(holdId, status), 'holds_end_on_the_right_side_of_expiry');
  });

  it('R5: rejects "expired" before the deadline', async () => {
    const holdId = await holdSeat('A-1-1');
    await expectViolation(endHold(holdId, 'expired'), 'holds_end_on_the_right_side_of_expiry');
  });

  it('R5: never lets a finished hold change its outcome', async () => {
    const holdId = await holdSeat('A-1-1');
    await endHold(holdId, 'cancelled');
    await expectViolation(endHold(holdId, 'confirmed'), 'keep_final_status');
  });

  it('rejects a seventh seat', async () => {
    const holdId = await insertHold();
    await expectViolation(claim(holdId, 'A-1-7', 7), 'hold_seats_position_check');
  });

  it('rejects seats of another event', async () => {
    const holdId = await insertHold();
    const otherEvent = await createEvent();
    await expectViolation(claim(holdId, 'A-1-1', 1, otherEvent), 'hold_seats_follow_hold');
  });
});

describe('bookings', () => {
  it('rejects a booking for a hold that is not confirmed', async () => {
    await book(await holdSeat('A-1-1'));
    await expectViolation(commitChecks(), 'bookings_hold_is_confirmed');
  });

  it('rejects a confirmed hold without a booking', async () => {
    const holdId = await holdSeat('A-1-1');
    await endHold(holdId, 'confirmed');
    await setSeat('A-1-1', 'booked', holdId);
    await expectViolation(commitChecks(), 'holds_confirmed_has_booking');
  });

  it("rejects a booking for someone else's hold", async () => {
    const holdId = await holdSeat('A-1-1');
    await endHold(holdId, 'confirmed');
    await setSeat('A-1-1', 'booked', holdId);
    await book(holdId, 'mallory');
    await expectViolation(commitChecks(), 'bookings_hold_is_confirmed');
  });
});

describe('waitlist', () => {
  it('rejects a second waiting entry for the same user and section', async () => {
    await joinWaitlist();
    await expectViolation(joinWaitlist(), 'waitlist_one_waiting_entry');
  });

  it('R7: rejects a second offer for the same entry', async () => {
    const entryId = await joinWaitlist();
    await db.query(`UPDATE waitlist_entries SET status = 'offered' WHERE id = $1`, [entryId]);
    const first = await holdSeat('A-1-1', { entryId });
    await endHold(first, 'cancelled');
    await setSeat('A-1-1', 'free', null);
    await commitChecks();
    await expectViolation(insertHold({ entryId }), 'holds_one_offer_per_entry');
  });

  it('rejects an offer that leaves its entry waiting', async () => {
    const entryId = await joinWaitlist();
    await insertHold({ entryId });
    await expectViolation(commitChecks(), 'holds_offer_matches_entry');
  });

  it("rejects an offer made to someone other than the entry's user", async () => {
    const entryId = await joinWaitlist();
    await db.query(`UPDATE waitlist_entries SET status = 'offered' WHERE id = $1`, [entryId]);
    await insertHold({ entryId, user: 'mallory' });
    await expectViolation(commitChecks(), 'holds_offer_matches_entry');
  });

  it('rejects "offered" without an offer', async () => {
    const entryId = await joinWaitlist();
    await db.query(`UPDATE waitlist_entries SET status = 'offered' WHERE id = $1`, [entryId]);
    await expectViolation(commitChecks(), 'waitlist_offered_has_hold');
  });

  it('never puts a cancelled entry back in the queue', async () => {
    const entryId = await joinWaitlist();
    await db.query(`UPDATE waitlist_entries SET status = 'cancelled' WHERE id = $1`, [entryId]);
    await expectViolation(
      db.query(`UPDATE waitlist_entries SET status = 'waiting' WHERE id = $1`, [entryId]),
      'keep_final_status',
    );
  });
});

describe('idempotency keys', () => {
  it('never stores a 429 response', async () => {
    const insert = db.query(
      `INSERT INTO idempotency_keys (user_id, key, fingerprint, status_code, response_body)
       VALUES ('alice', 'key', 'hash', 429, '{}')`,
    );
    await expectViolation(insert, 'idempotency_keys_status_code_check');
  });
});

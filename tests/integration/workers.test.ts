import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cancel, confirm, newUser, type ApiResult } from '../support/api.js';
import {
  ageHold,
  auditConsistency,
  createTestEvent,
  disposeTestData,
  lockSection,
} from '../support/database.js';
import {
  compose,
  docker,
  entryState,
  holdOrFail,
  joinOrFail,
  me,
  releasingSeats,
  sectionSeats,
  startWorkers,
  WORKERS,
} from '../support/scenario.js';
import { API_INSTANCE_URLS, createPool } from '../support/stack.js';
import { sleep, waitFor } from '../support/wait.js';

const pool = createPool();
let eventId: string;

beforeAll(async () => {
  eventId = await createTestEvent(pool);
});
afterAll(async () => {
  startWorkers();
  expect(await auditConsistency(pool, eventId)).toEqual([]);
  await disposeTestData(pool);
  await pool.end();
});

const holdStatus = async (holdId: string) =>
  (await pool.query<{ status: string }>('SELECT status FROM holds WHERE id = $1', [holdId]))
    .rows[0]!.status;

async function seatStates(seatIds: string[]) {
  const { rows } = await pool.query<{ seat_id: string; status: string; hold_id: string | null }>(
    `SELECT seat_id, status, hold_id FROM seats WHERE event_id = $1 AND seat_id = ANY($2)
     ORDER BY seat_id`,
    [eventId, seatIds],
  );
  return rows;
}

describe('R4: automatic expiry', () => {
  it('expires an overdue hold and puts its seats back on sale, with no booking', async () => {
    const user = newUser();
    const created = await holdOrFail(eventId, user, ['A-1-1', 'A-1-2']);
    await ageHold(pool, created.holdId, '10 minutes');
    await waitFor(async () => (await holdStatus(created.holdId)) === 'expired', 'the expiry');
    expect(await seatStates(['A-1-1', 'A-1-2'])).toEqual([
      { seat_id: 'A-1-1', status: 'free', hold_id: null },
      { seat_id: 'A-1-2', status: 'free', hold_id: null },
    ]);
    expect((await me(eventId, user)).activeHold).toBeNull();
    const bookings = await pool.query('SELECT 1 FROM bookings WHERE hold_id = $1', [
      created.holdId,
    ]);
    expect(bookings.rows).toEqual([]);
  });

  it('never expires a hold before its deadline', async () => {
    const user = newUser();
    const created = await holdOrFail(eventId, user, ['A-2-1']);
    await ageHold(pool, created.holdId, '9 minutes 58 seconds');
    await sleep(1_000);
    expect(await holdStatus(created.holdId)).toBe('active');
    await waitFor(async () => (await holdStatus(created.holdId)) === 'expired', 'the expiry');
    const { rows } = await pool.query<{ early: boolean }>(
      'SELECT ended_at < expires_at AS early FROM holds WHERE id = $1',
      [created.holdId],
    );
    expect(rows[0]!.early).toBe(false);
  });

  it('expires many overdue holds at once, each exactly once', async () => {
    const seats = sectionSeats('B').slice(0, 40);
    const holds = await Promise.all(
      seats.map((seat) => holdOrFail(eventId, newUser('many'), [seat])),
    );
    await pool.query(
      `UPDATE holds SET created_at = created_at - interval '10 minutes',
                        expires_at = expires_at - interval '10 minutes'
       WHERE id = ANY($1)`,
      [holds.map((h) => h.holdId)],
    );
    await waitFor(
      async () => (await seatStates(seats)).every((seat) => seat.status === 'free'),
      'all 40 expiries',
    );
    const { rows } = await pool.query<{ status: string; count: number }>(
      `SELECT status, count(*)::int AS count FROM holds WHERE id = ANY($1) GROUP BY status`,
      [holds.map((h) => h.holdId)],
    );
    expect(rows).toEqual([{ status: 'expired', count: 40 }]);
  });

  it('releases every section of a multi-section hold, to the waitlist where someone waits', async () => {
    const user = newUser();
    const created = await holdOrFail(eventId, user, ['C-9-1', 'D-9-1', 'E-9-1']);
    const waiting = newUser();
    const entry = await joinOrFail(eventId, waiting, 'D', 1);
    await ageHold(pool, created.holdId, '10 minutes');
    await waitFor(
      async () => (await entryState(pool, entry.entryId)).status === 'offered',
      'offer',
    );
    await waitFor(async () => (await releasingSeats(pool, eventId)) === 0, 'the allocation pass');

    // The entry takes the first seat of the section, which was free and reserved with the rest.
    expect((await entryState(pool, entry.entryId)).offers).toMatchObject([
      { status: 'active', seatIds: ['D-1-1'] },
    ]);
    const [c, d, e] = await seatStates(['C-9-1', 'D-9-1', 'E-9-1']);
    expect([c!.status, d!.status, e!.status]).toEqual(['free', 'free', 'free']);
    expect(await holdStatus(created.holdId)).toBe('expired');
  });

  it('changes nothing when the workers keep running over finished work', async () => {
    await waitFor(async () => (await releasingSeats(pool, eventId)) === 0, 'idle');
    const snapshot = () =>
      pool.query(
        `SELECT (SELECT md5(string_agg(seat_id || status || coalesce(hold_id::text, ''), ',' ORDER BY seat_id))
                 FROM seats WHERE event_id = $1) AS seats,
                (SELECT md5(string_agg(id::text || status, ',' ORDER BY id))
                 FROM holds WHERE event_id = $1) AS holds,
                (SELECT md5(string_agg(id::text || status, ',' ORDER BY id))
                 FROM waitlist_entries WHERE event_id = $1) AS entries`,
        [eventId],
      );
    const before = (await snapshot()).rows;
    await sleep(2_000); // about eight loops of each worker
    expect((await snapshot()).rows).toEqual(before);
  });
});

describe('T2: confirm and expiry race at the deadline', () => {
  type Outcome = 'confirmed' | 'expired';

  /** Who waits for a lock right now, by application name (api-1, worker-2, …). */
  async function waitingForLocks(): Promise<string[]> {
    const { rows } = await pool.query<{ name: string }>(
      `SELECT application_name AS name FROM pg_stat_activity WHERE wait_event_type = 'Lock'`,
    );
    return rows.map((row) => row.name);
  }

  /** Checks that the hold ended in exactly one complete, consistent way, and returns which. */
  async function outcomeOf(holdId: string, seatId: string, response: ApiResult): Promise<Outcome> {
    await waitFor(async () => (await holdStatus(holdId)) !== 'active', 'the hold to end');
    const status = await holdStatus(holdId);
    const bookings = await pool.query('SELECT 1 FROM bookings WHERE hold_id = $1', [holdId]);
    const [seat] = await seatStates([seatId]);
    const claim = await pool.query<{ is_open: boolean }>(
      'SELECT is_open FROM hold_seats WHERE hold_id = $1',
      [holdId],
    );
    if (status === 'confirmed') {
      expect(response.status, response.text).toBe(200);
      expect(bookings.rows).toHaveLength(1);
      expect(seat).toEqual({ seat_id: seatId, status: 'booked', hold_id: holdId });
      expect(claim.rows).toEqual([{ is_open: true }]);
      return 'confirmed';
    }
    expect(status).toBe('expired');
    expect([response.status, response.errorCode()]).toEqual([409, 'HOLD_EXPIRED']);
    expect(bookings.rows).toEqual([]);
    expect(seat).toEqual({ seat_id: seatId, status: 'free', hold_id: null });
    expect(claim.rows).toEqual([{ is_open: false }]);
    return 'expired';
  }

  it('50 times: an overdue hold, a confirm and an expiry worker released at the same moment', async () => {
    const outcomes: Outcome[] = [];
    const workersSeen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const seatId = sectionSeats('A')[50 + i]!;
      const user = newUser('t2');
      const created = await holdOrFail(eventId, user, [seatId]);
      const lock = await lockSection(pool, eventId, 'A');
      let response: Promise<ApiResult>;
      try {
        await ageHold(pool, created.holdId, '10 minutes');
        // A real worker found the due hold and now waits for the section, like the confirm.
        await waitFor(
          async () => (await waitingForLocks()).some((name) => name.startsWith('worker-')),
          'a worker to wait for the section',
        );
        response = confirm(created.holdId, user, { baseUrl: API_INSTANCE_URLS[i % 2] });
        await waitFor(
          async () => (await waitingForLocks()).some((name) => name.startsWith('api-')),
          'the confirm to wait for the section',
        );
        for (const name of await waitingForLocks())
          if (name.startsWith('worker-')) workersSeen.add(name);
      } finally {
        await lock.release();
      }
      outcomes.push(await outcomeOf(created.holdId, seatId, await response));
    }
    const distribution = { confirmed: 0, expired: 0 };
    for (const outcome of outcomes) distribution[outcome]++;
    console.log(
      `T2 after the deadline: ${JSON.stringify(distribution)}, workers ${[...workersSeen].join(', ')}`,
    );
    // Past the deadline only expiry is consistent (R5); the point is that it is complete each time.
    expect(distribution).toEqual({ confirmed: 0, expired: 50 });
  }, 180_000);

  it('50 times: the lock opens within ±20 ms of the deadline, either may win, never both', async () => {
    const outcomes: Outcome[] = [];
    for (let i = 0; i < 50; i++) {
      const seatId = sectionSeats('E')[i]!;
      const user = newUser('t2-edge');
      const created = await holdOrFail(eventId, user, [seatId]);
      const lock = await lockSection(pool, eventId, 'E');
      let response: Promise<ApiResult>;
      try {
        // Deadline 400 ms from now, by the database clock.
        await pool.query(
          `WITH deadline AS (SELECT clock_timestamp() + interval '400 milliseconds' AS at)
           UPDATE holds SET created_at = deadline.at - interval '10 minutes', expires_at = deadline.at
           FROM deadline WHERE id = $1`,
          [created.holdId],
        );
        response = confirm(created.holdId, user, { baseUrl: API_INSTANCE_URLS[i % 2] });
        await waitFor(
          async () => (await waitingForLocks()).some((name) => name.startsWith('api-')),
          'the confirm to wait for the section',
        );
        // Sweep the release moment across the deadline: -20 ms to +20 ms in 4 ms steps.
        const offsetMs = ((i % 11) - 5) * 4;
        const { rows } = await pool.query<{ ms: number }>(
          `SELECT extract(epoch FROM expires_at - clock_timestamp()) * 1000 AS ms
           FROM holds WHERE id = $1`,
          [created.holdId],
        );
        await sleep(Math.max(0, Number(rows[0]!.ms) + offsetMs));
      } finally {
        await lock.release();
      }
      outcomes.push(await outcomeOf(created.holdId, seatId, await response));
    }
    const distribution = { confirmed: 0, expired: 0 };
    for (const outcome of outcomes) distribution[outcome]++;
    console.log(`T2 at the deadline: ${JSON.stringify(distribution)}`);
    expect(distribution.confirmed + distribution.expired).toBe(50);
  }, 180_000);

  it('lets a confirm win when it arrives just before the deadline', async () => {
    for (let i = 0; i < 5; i++) {
      const seatId = sectionSeats('E')[60 + i]!;
      const user = newUser();
      const created = await holdOrFail(eventId, user, [seatId]);
      await ageHold(pool, created.holdId, '9 minutes 59.5 seconds');
      const response = await confirm(created.holdId, user);
      expect(await outcomeOf(created.holdId, seatId, response)).toBe('confirmed');
    }
    // The workers see confirmed holds and leave them alone.
    await sleep(1_000);
    const { rows } = await pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM holds
       WHERE event_id = $1 AND status = 'confirmed' AND ended_at >= expires_at`,
      [eventId],
    );
    expect(rows[0]!.count).toBe(0);
  });
});

describe('worker operation', () => {
  it('stops gracefully on SIGTERM and works again after a restart', async () => {
    const since = new Date().toISOString();
    const started = Date.now();
    compose('stop', 'worker-1');
    // Well inside the 15 s grace period, so Docker never had to send SIGKILL (exit code 137).
    expect(Date.now() - started).toBeLessThan(10_000);
    const container = compose('ps', '-a', '-q', 'worker-1').trim();
    // 143: after closing, Nest re-raises SIGTERM so the exit status still names the signal.
    expect(docker('inspect', '-f', '{{.State.ExitCode}}', container).trim()).toBe('143');
    const events = compose('logs', '--no-log-prefix', 'worker-1', '--since', since)
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map(
        (line) => (JSON.parse(line) as { message: { event?: string; signal?: string } }).message,
      );
    expect(events.map((event) => event.event)).toEqual(
      expect.arrayContaining(['worker_stopping', 'worker_stopped']) as unknown,
    );
    expect(events.find((event) => event.event === 'worker_stopped')?.signal).toBe('SIGTERM');

    startWorkers();
    const user = newUser();
    const created = await holdOrFail(eventId, user, ['C-5-5']);
    await ageHold(pool, created.holdId, '10 minutes');
    await waitFor(async () => (await holdStatus(created.holdId)) === 'expired', 'the expiry');
  });

  it('deletes idempotency keys older than 24 hours and keeps younger ones', async () => {
    const user = newUser('keys');
    await pool.query(
      `INSERT INTO idempotency_keys (user_id, key, fingerprint, status_code, response_body, created_at)
       SELECT $1, 'old-' || n, 'x', 200, '{}', clock_timestamp() - interval '25 hours'
       FROM generate_series(1, 1200) AS n`,
      [user],
    );
    const fresh = await holdOrFail(eventId, user, ['C-6-6']);
    await cancel(fresh.holdId, user);
    await pool.query(
      `INSERT INTO idempotency_keys (user_id, key, fingerprint, status_code, response_body, created_at)
       VALUES ($1, 'young', 'x', 200, '{}', clock_timestamp() - interval '23 hours')`,
      [user],
    );
    // Cleanup runs on a worker's first loop and then once a minute: restart to trigger it.
    compose('restart', ...WORKERS);
    await waitFor(async () => (await keysOf(pool, user)).length === 1, 'the cleanup', 30_000);
    expect(await keysOf(pool, user)).toEqual(['young']);
  });
});

async function keysOf(db: Pool, user: string) {
  const { rows } = await db.query<{ key: string }>(
    'SELECT key FROM idempotency_keys WHERE user_id = $1 ORDER BY key',
    [user],
  );
  return rows.map((row) => row.key);
}

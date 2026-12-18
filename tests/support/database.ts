import { randomUUID } from 'node:crypto';
import { DEMO_EVENT_ID } from '@seat-booking/contracts';
import type { Pool, PoolClient } from 'pg';
import { testUsers } from './api.js';

const TEST_EVENT_NAME = 'Integration test';
const createdEvents = new Set<string>();

/** A new event with the same 500 seats as the seeded one, so that each test starts clean. */
export async function createTestEvent(pool: Pool): Promise<string> {
  const id = randomUUID();
  createdEvents.add(id);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO events (id, name, starts_at, timezone)
       VALUES ($1, $2, now() + interval '30 days', 'Asia/Amman')`,
      [id, TEST_EVENT_NAME],
    );
    await client.query(
      `INSERT INTO sections (event_id, code) SELECT $1, unnest(ARRAY['A','B','C','D','E'])`,
      [id],
    );
    await client.query(
      `INSERT INTO seats (event_id, section, row_no, seat_no)
       SELECT $1, section, row_no, seat_no
       FROM unnest(ARRAY['A','B','C','D','E']) AS section,
            generate_series(1, 10) AS row_no, generate_series(1, 10) AS seat_no`,
      [id],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  return id;
}

/**
 * Removes the events this test file created, everything in them, and the idempotency keys of the
 * user ids it registered. Refuses any other event, the demonstration event above all. Call it
 * after the consistency audit, so that a failed audit leaves the data for inspection.
 */
export async function disposeTestData(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const eventId of createdEvents) {
      if (eventId === DEMO_EVENT_ID) throw new Error('Refusing to delete the demonstration event');
      const { rows } = await client.query<{ name: string }>(
        'SELECT name FROM events WHERE id = $1 FOR UPDATE',
        [eventId],
      );
      if (rows[0]?.name !== TEST_EVENT_NAME) {
        throw new Error(`Refusing to delete event ${eventId}: it was not created by the tests`);
      }
      // Children first; the deferred cross-table checks run at commit, when all are gone.
      for (const table of [
        'bookings',
        'hold_seats',
        'holds',
        'waitlist_entries',
        'seats',
        'sections',
      ]) {
        await client.query(`DELETE FROM ${table} WHERE event_id = $1`, [eventId]);
      }
      await client.query('DELETE FROM events WHERE id = $1', [eventId]);
    }
    await client.query('DELETE FROM idempotency_keys WHERE user_id = ANY($1)', [testUsers()]);
    await client.query('COMMIT');
    createdEvents.clear();
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

/** Moves a hold back in time, as if it had been created `ago` earlier. */
export async function ageHold(pool: Pool, holdId: string, ago: string): Promise<void> {
  await pool.query(
    `UPDATE holds SET created_at = created_at - $2::interval, expires_at = expires_at - $2::interval
     WHERE id = $1`,
    [holdId, ago],
  );
}

/** Holds the lock of a section, as a slow transaction would, until release() is called. */
export async function lockSection(pool: Pool, eventId: string, section: string) {
  const client: PoolClient = await pool.connect();
  await client.query('BEGIN');
  await client.query(`SELECT 1 FROM sections WHERE event_id = $1 AND code = $2 FOR NO KEY UPDATE`, [
    eventId,
    section,
  ]);
  return {
    release: async () => {
      await client.query('COMMIT');
      client.release();
    },
  };
}

export interface SeatRow {
  seat_id: string;
  status: string;
  hold_id: string | null;
}

export async function seatsOf(pool: Pool, eventId: string, seatIds: string[]): Promise<SeatRow[]> {
  const { rows } = await pool.query<SeatRow>(
    `SELECT seat_id, status, hold_id FROM seats
     WHERE event_id = $1 AND seat_id = ANY($2) ORDER BY seat_id`,
    [eventId, seatIds],
  );
  return rows;
}

export async function holdsOf(pool: Pool, eventId: string, userId: string) {
  const { rows } = await pool.query<{ id: string; status: string }>(
    `SELECT id, status FROM holds WHERE event_id = $1 AND user_id = $2 ORDER BY created_at`,
    [eventId, userId],
  );
  return rows;
}

/**
 * Checks, directly in PostgreSQL, that the tables agree with each other. Returns every problem
 * found; an empty list means the data is consistent. Independent of the API's own logic.
 */
export async function auditConsistency(pool: Pool, eventId?: string): Promise<string[]> {
  const scope = eventId ? 'AND event_id = $1' : '';
  const params = eventId ? [eventId] : [];
  const checks: Record<string, string> = {
    'seat booked by more than one confirmed hold': `
      SELECT claim.event_id, claim.seat_id FROM hold_seats AS claim
      JOIN holds AS hold ON hold.id = claim.hold_id
      WHERE hold.status = 'confirmed' ${scope.replace('event_id', 'claim.event_id')}
      GROUP BY claim.event_id, claim.seat_id HAVING count(*) > 1`,
    'seat with more than one open claim': `
      SELECT event_id, seat_id FROM hold_seats WHERE is_open ${scope}
      GROUP BY event_id, seat_id HAVING count(*) > 1`,
    'held or booked seat whose hold does not match': `
      SELECT seat.seat_id FROM seats AS seat
      LEFT JOIN holds AS hold ON hold.id = seat.hold_id
      WHERE seat.status IN ('held', 'booked') ${scope.replace('event_id', 'seat.event_id')}
        AND (hold.id IS NULL
          OR (seat.status = 'held') <> (hold.status = 'active')
          OR (seat.status = 'booked') <> (hold.status = 'confirmed'))`,
    'open claim whose seat points elsewhere': `
      SELECT claim.seat_id FROM hold_seats AS claim
      JOIN seats AS seat USING (event_id, seat_id)
      WHERE claim.is_open AND seat.hold_id IS DISTINCT FROM claim.hold_id
        ${scope.replace('event_id', 'claim.event_id')}`,
    'confirmed hold without exactly one booking': `
      SELECT hold.id FROM holds AS hold
      LEFT JOIN bookings AS booking ON booking.hold_id = hold.id
      WHERE hold.status = 'confirmed' ${scope.replace('event_id', 'hold.event_id')}
      GROUP BY hold.id HAVING count(booking.id) <> 1`,
    'user with more than one active hold': `
      SELECT event_id, user_id FROM holds WHERE status = 'active' ${scope}
      GROUP BY event_id, user_id HAVING count(*) > 1`,
    // The schema accepts these; the application must not produce them.
    'hold without any seat': `
      SELECT hold.id FROM holds AS hold
      WHERE NOT EXISTS (SELECT 1 FROM hold_seats WHERE hold_id = hold.id)
        ${scope.replace('event_id', 'hold.event_id')}`,
    'releasing seat that belongs to a hold': `
      SELECT seat_id FROM seats WHERE status = 'releasing' AND hold_id IS NOT NULL ${scope}`,
    'offered entry without exactly one offer, or an offer for an entry that is not offered': `
      SELECT entry.id FROM waitlist_entries AS entry
      LEFT JOIN holds AS offer ON offer.waitlist_entry_id = entry.id
      WHERE true ${scope.replace('event_id', 'entry.event_id')}
      GROUP BY entry.id, entry.status
      HAVING (entry.status = 'offered') <> (count(offer.id) = 1) OR count(offer.id) > 1`,
    'offer whose seats do not match its entry (count or section)': `
      SELECT offer.id FROM holds AS offer
      JOIN waitlist_entries AS entry ON entry.id = offer.waitlist_entry_id
      JOIN hold_seats AS claim ON claim.hold_id = offer.id
      JOIN seats AS seat ON seat.event_id = claim.event_id AND seat.seat_id = claim.seat_id
      WHERE true ${scope.replace('event_id', 'offer.event_id')}
      GROUP BY offer.id, entry.seat_count, entry.section
      HAVING count(*) <> entry.seat_count OR bool_or(seat.section <> entry.section)`,
  };
  const problems: string[] = [];
  for (const [name, query] of Object.entries(checks)) {
    const { rowCount } = await pool.query(query, params);
    if (rowCount) problems.push(`${name}: ${rowCount}`);
  }
  return problems;
}

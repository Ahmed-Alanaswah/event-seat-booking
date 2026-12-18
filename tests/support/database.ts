import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';

/** A new event with the same 500 seats as the seeded one, so that each test starts clean. */
export async function createTestEvent(pool: Pool): Promise<string> {
  const id = randomUUID();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `INSERT INTO events (id, name, starts_at, timezone)
       VALUES ($1, 'Integration test', now() + interval '30 days', 'Asia/Amman')`,
      [id],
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
  };
  const problems: string[] = [];
  for (const [name, query] of Object.entries(checks)) {
    const { rowCount } = await pool.query(query, params);
    if (rowCount) problems.push(`${name}: ${rowCount}`);
  }
  return problems;
}

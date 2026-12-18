import { sql } from 'kysely';
import type { DatabaseTransaction } from '../../platform/database/transaction-runner.js';
import type { Database } from '../../platform/database/database.js';

export interface HoldOwner {
  eventId: string;
  userId: string;
  /** Sorted. A hold's seats never change, so this can be read before any lock is taken. */
  sections: string[];
}

export async function findHoldOwner(
  db: Database | DatabaseTransaction,
  holdId: string,
): Promise<HoldOwner | undefined> {
  const { rows } = await sql<HoldOwner>`
    SELECT hold.event_id AS "eventId", hold.user_id AS "userId",
           array_agg(DISTINCT seat.section ORDER BY seat.section) AS sections
    FROM holds AS hold
    JOIN hold_seats AS claim ON claim.hold_id = hold.id
    JOIN seats AS seat ON seat.event_id = claim.event_id AND seat.seat_id = claim.seat_id
    WHERE hold.id = ${holdId}
    GROUP BY hold.id`.execute(db);
  return rows[0];
}

export type HoldEnding = 'confirmed' | 'cancelled' | 'expired';

/**
 * The decision point for every way a hold can end. One statement reads the database clock once,
 * compares it with expires_at and records it as ended_at, so the decision and the
 * holds_end_on_the_right_side_of_expiry constraint always agree:
 *
 * - confirm and cancel need clock < expires_at;
 * - expire needs clock >= expires_at.
 *
 * Run it only after the hold's sections are locked, so the clock is read after any lock wait.
 * Returns false if the hold was not active, or not on the right side of its deadline.
 */
export async function endHold(
  trx: DatabaseTransaction,
  holdId: string,
  ending: HoldEnding,
): Promise<boolean> {
  const onTime =
    ending === 'expired' ? sql`clock.at >= hold.expires_at` : sql`clock.at < hold.expires_at`;
  const { rows } = await sql`
    WITH clock AS MATERIALIZED (SELECT clock_timestamp() AS at)
    UPDATE holds AS hold SET status = ${ending}, ended_at = clock.at
    FROM clock
    WHERE hold.id = ${holdId} AND hold.status = 'active' AND ${onTime}
    RETURNING hold.id`.execute(trx);
  return rows.length === 1;
}

export async function holdSeatIds(trx: DatabaseTransaction, holdId: string): Promise<string[]> {
  const { rows } = await sql<{ seat_id: string }>`
    SELECT seat_id FROM hold_seats WHERE hold_id = ${holdId} ORDER BY position`.execute(trx);
  return rows.map((row) => row.seat_id);
}

/** The user's active hold in this event, and whether it is past its deadline. */
export async function findActiveHold(
  trx: DatabaseTransaction,
  eventId: string,
  userId: string,
): Promise<{ id: string; overdue: boolean } | undefined> {
  const { rows } = await sql<{ id: string; overdue: boolean }>`
    SELECT id, expires_at <= clock_timestamp() AS overdue FROM holds
    WHERE event_id = ${eventId} AND user_id = ${userId} AND status = 'active'`.execute(trx);
  return rows[0];
}

/**
 * Thrown inside a transaction that met an overdue hold whose sections it has not locked. The
 * caller rolls back, expires the hold in its own transaction, and starts again: see "Overdue
 * holds" in docs/architecture/coordination.md.
 */
export class OverdueHoldFound extends Error {
  constructor(readonly holdId: string) {
    super('An overdue hold must be expired first');
  }
}

/** Enough for one overdue hold; more would mean holds keep going overdue, which is a bug. */
export const MAX_OVERDUE_RESTARTS = 3;

import { sql } from 'kysely';
import type { DatabaseTransaction } from '../../platform/database/transaction-runner.js';

/**
 * Gives back the seats of a hold that has just ended. In a section where someone is waiting, the
 * released seats and every other free seat of that section become "releasing", so the waitlist is
 * served from the whole section before any of it goes back on sale (R7). Elsewhere they become
 * free. See "Waitlist priority" in docs/architecture/coordination.md.
 *
 * The caller must hold the locks of the hold's sections, which also serialize waitlist joins.
 */
export async function releaseHoldSeats(
  trx: DatabaseTransaction,
  eventId: string,
  holdId: string,
): Promise<void> {
  await sql`
    WITH released AS (
      SELECT seat_id, section FROM seats WHERE event_id = ${eventId} AND hold_id = ${holdId}
    ),
    waited_for AS (
      SELECT DISTINCT released.section FROM released
      WHERE EXISTS (
        SELECT 1 FROM waitlist_entries AS entry
        WHERE entry.event_id = ${eventId}
          AND entry.section = released.section
          AND entry.status = 'waiting'
      )
    )
    UPDATE seats AS seat
    SET hold_id = NULL,
        status = CASE WHEN seat.section IN (SELECT section FROM waited_for)
                      THEN 'releasing' ELSE 'free' END
    WHERE seat.event_id = ${eventId}
      AND (seat.hold_id = ${holdId}
           OR (seat.status = 'free' AND seat.section IN (SELECT section FROM waited_for)))`.execute(
    trx,
  );
}

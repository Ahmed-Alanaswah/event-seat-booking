import { sql } from 'kysely';
import type { DatabaseTransaction } from '../../platform/database/transaction-runner.js';

/**
 * Gives back the seats of a hold that has just ended. Seats in a section where someone is waiting
 * become "releasing", so that the waitlist is served before they go back on sale (R7). The caller
 * must hold the locks of those sections, which also serialize waitlist joins.
 */
export async function releaseHoldSeats(
  trx: DatabaseTransaction,
  eventId: string,
  holdId: string,
): Promise<void> {
  await sql`
    UPDATE seats AS seat
    SET hold_id = NULL,
        status = CASE
          WHEN EXISTS (
            SELECT 1 FROM waitlist_entries AS entry
            WHERE entry.event_id = seat.event_id
              AND entry.section = seat.section
              AND entry.status = 'waiting'
          ) THEN 'releasing'
          ELSE 'free'
        END
    WHERE seat.event_id = ${eventId} AND seat.hold_id = ${holdId}`.execute(trx);
}

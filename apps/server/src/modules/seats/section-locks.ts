import { sql } from 'kysely';
import type { DatabaseTransaction } from '../../platform/database/transaction-runner.js';

/**
 * Locks the given sections in code order. Every write to seats, holds or waitlist entries starts
 * here: see docs/architecture/coordination.md.
 *
 * FOR NO KEY UPDATE excludes other writers but not foreign-key checks, which take FOR KEY SHARE.
 */
export async function lockSections(
  trx: DatabaseTransaction,
  eventId: string,
  sections: Iterable<string>,
): Promise<void> {
  const codes = [...new Set(sections)].sort();
  await sql`
    SELECT code FROM sections
    WHERE event_id = ${eventId} AND code = ANY(${codes}::text[])
    ORDER BY code
    FOR NO KEY UPDATE`.execute(trx);
}

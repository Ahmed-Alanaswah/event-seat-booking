import { sql } from 'kysely';
import type { DatabaseTransaction } from '../../platform/database/transaction-runner.js';

/**
 * Locks the given sections in code order. Every write to seats, holds or waitlist entries starts
 * here: see docs/architecture/coordination.md.
 *
 * FOR NO KEY UPDATE excludes other writers but not foreign-key checks, which take FOR KEY SHARE.
 * Returns the codes it locked: a section that does not exist is not among them.
 */
export async function lockSections(
  trx: DatabaseTransaction,
  eventId: string,
  sections: Iterable<string>,
): Promise<string[]> {
  const codes = [...new Set(sections)].sort();
  const { rows } = await sql<{ code: string }>`
    SELECT code FROM sections
    WHERE event_id = ${eventId} AND code = ANY(${codes}::text[])
    ORDER BY code
    FOR NO KEY UPDATE`.execute(trx);
  return rows.map((row) => row.code);
}

/**
 * Locks one section if no one else holds it, without waiting. For the workers, as the first
 * lock of a transaction: false means "busy, try again later", never "nothing to do".
 */
export async function tryLockSection(
  trx: DatabaseTransaction,
  eventId: string,
  section: string,
): Promise<boolean> {
  const { rows } = await sql`
    SELECT code FROM sections
    WHERE event_id = ${eventId} AND code = ${section}
    FOR NO KEY UPDATE SKIP LOCKED`.execute(trx);
  return rows.length === 1;
}

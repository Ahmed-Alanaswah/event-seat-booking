import { ROWS_PER_SECTION, SEATS_PER_ROW, SECTIONS } from '@seat-booking/contracts';
import { sql } from 'kysely';
import type { Database } from '../../platform/database/database.js';

export interface NewEvent {
  id: string;
  name: string;
  /** Wall-clock time at the venue, for example "2027-06-20 20:00". */
  startsAtLocal: string;
  timezone: string;
}

/**
 * Creates an event with its 500 free seats. Rows that already exist are left exactly as they
 * are, so repeating the call never duplicates or resets anything.
 */
export async function createEvent(db: Database, event: NewEvent): Promise<{ created: boolean }> {
  return db.transaction().execute(async (trx) => {
    const inserted = await sql`
      INSERT INTO events (id, name, starts_at, timezone)
      VALUES (
        ${event.id}, ${event.name},
        ${event.startsAtLocal}::timestamp AT TIME ZONE ${event.timezone}, ${event.timezone}
      )
      ON CONFLICT DO NOTHING`.execute(trx);

    await sql`
      INSERT INTO sections (event_id, code)
      SELECT ${event.id}::uuid, code FROM unnest(${[...SECTIONS]}::text[]) AS code
      ON CONFLICT DO NOTHING`.execute(trx);

    await sql`
      INSERT INTO seats (event_id, section, row_no, seat_no)
      SELECT ${event.id}::uuid, code, row_no, seat_no
      FROM unnest(${[...SECTIONS]}::text[]) AS code,
           generate_series(1, ${ROWS_PER_SECTION}::int) AS row_no,
           generate_series(1, ${SEATS_PER_ROW}::int) AS seat_no
      ON CONFLICT DO NOTHING`.execute(trx);

    return { created: inserted.numAffectedRows === 1n };
  });
}

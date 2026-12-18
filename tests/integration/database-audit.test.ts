import { afterAll, describe, expect, it } from 'vitest';
import { auditConsistency } from '../support/database.js';
import { createPool, DEMO_EVENT_ID } from '../support/stack.js';

/** Reads only. Test files run one at a time, so no other test is writing while this runs. */
const pool = createPool();
afterAll(() => pool.end());

describe('the whole database', () => {
  it('passes the consistency audit, every event included', async () => {
    expect(await auditConsistency(pool)).toEqual([]);
  });

  it('still has the demonstration event as seeded: 500 seats in sections A to E', async () => {
    const { rows } = await pool.query<{ name: string; timezone: string; starts_at: Date }>(
      'SELECT name, timezone, starts_at FROM events WHERE id = $1',
      [DEMO_EVENT_ID],
    );
    expect(rows).toEqual([
      {
        name: 'Summer Concert',
        timezone: 'Asia/Amman',
        starts_at: new Date('2027-06-20T17:00:00Z'),
      },
    ]);
    const seats = await pool.query<{ section: string; seats: number }>(
      `SELECT section, count(*)::int AS seats FROM seats WHERE event_id = $1
       GROUP BY section ORDER BY section`,
      [DEMO_EVENT_ID],
    );
    expect(seats.rows).toEqual(
      ['A', 'B', 'C', 'D', 'E'].map((section) => ({ section, seats: 100 })),
    );
  });
});

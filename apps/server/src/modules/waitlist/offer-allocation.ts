import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { Database } from '../../platform/database/database.js';
import {
  TransactionRunner,
  type DatabaseTransaction,
} from '../../platform/database/transaction-runner.js';
import { FaultInjector } from '../../platform/testing/fault-injection.js';
import { HoldExpiry } from '../holds/hold-expiry.js';
import { findActiveHold, MAX_OVERDUE_RESTARTS, OverdueHoldFound } from '../holds/hold-queries.js';
import { tryLockSection } from '../seats/section-locks.js';
import { chooseSeats } from './seat-choice.js';

export interface PendingSection {
  eventId: string;
  section: string;
}

export type PassResult =
  | { kind: 'offered'; holdId: string; entryId: string; seatIds: string[] }
  /** Nobody could be served: the remaining releasing seats went back on sale. */
  | { kind: 'released'; seats: number }
  /** Another transaction holds the section. Try again later. */
  | { kind: 'busy' }
  /** No releasing seats left: another pass already finished the work. */
  | { kind: 'idle' };

/**
 * Serves the waitlist of one section from its "releasing" seats (R7). See "Waitlist priority" and
 * "Workers" in docs/architecture/coordination.md.
 */
@Injectable()
export class OfferAllocator {
  private readonly logger = new Logger(OfferAllocator.name);

  constructor(
    private readonly database: Database,
    private readonly transactions: TransactionRunner,
    private readonly expiry: HoldExpiry,
    private readonly faults: FaultInjector,
  ) {}

  /** Sections with seats waiting to be offered. Read without locks; each pass checks again. */
  async pendingSections(): Promise<PendingSection[]> {
    const { rows } = await sql<PendingSection>`
      SELECT DISTINCT event_id AS "eventId", section FROM seats
      WHERE status = 'releasing'`.execute(this.database);
    return rows;
  }

  /** One transaction: at most one offer, or the section's remaining seats back on sale. */
  async runPass(eventId: string, section: string): Promise<PassResult> {
    for (let restart = 0; ; restart++) {
      try {
        const result = await this.transactions.run((trx) => this.pass(trx, eventId, section));
        if (result.kind === 'offered') await this.faults.reach('allocation-after-commit');
        return result;
      } catch (error) {
        if (!(error instanceof OverdueHoldFound) || restart === MAX_OVERDUE_RESTARTS) throw error;
        // Not a reason to skip the entry: end that hold first, then run the pass again.
        this.logger.log({
          event: 'allocation_restarted',
          reason: 'overdue_hold',
          eventId,
          section,
          holdId: error.holdId,
        });
        await this.expiry.expire(error.holdId);
      }
    }
  }

  private async pass(
    trx: DatabaseTransaction,
    eventId: string,
    section: string,
  ): Promise<PassResult> {
    if (!(await tryLockSection(trx, eventId, section))) return { kind: 'busy' };

    const { rows: seats } = await sql<{ seatId: string; row: number; number: number }>`
      SELECT seat_id AS "seatId", row_no AS "row", seat_no AS "number" FROM seats
      WHERE event_id = ${eventId} AND section = ${section} AND status = 'releasing'`.execute(trx);
    if (seats.length === 0) return { kind: 'idle' };

    const { rows: entries } = await sql<{ id: string; userId: string; count: number }>`
      SELECT id, user_id AS "userId", seat_count AS "count" FROM waitlist_entries
      WHERE event_id = ${eventId} AND section = ${section} AND status = 'waiting'
      ORDER BY seq`.execute(trx);

    for (const entry of entries) {
      // Too many seats: skipped, but it keeps its place for the next release.
      const seatIds = chooseSeats(seats, entry.count);
      if (!seatIds) continue;
      const current = await findActiveHold(trx, eventId, entry.userId);
      if (current?.overdue) throw new OverdueHoldFound(current.id);
      // An active hold: skipped, keeps its place (see README, "Assumptions").
      if (current) continue;

      await this.faults.reach('allocation-before-first-write');
      const holdId = await insertOffer(trx, eventId, entry);
      // The user's hold or offer in another section committed while this one waited for it.
      if (!holdId) continue;
      await this.faults.reach('allocation-after-first-write');

      await sql`
        INSERT INTO hold_seats (hold_id, event_id, seat_id, position)
        SELECT ${holdId}, ${eventId}, seat_id, position::smallint
        FROM unnest(${seatIds}::text[]) WITH ORDINALITY AS chosen (seat_id, position)`.execute(trx);
      const taken = await sql`
        UPDATE seats SET status = 'held', hold_id = ${holdId}
        WHERE event_id = ${eventId} AND seat_id = ANY(${seatIds}::text[])
          AND status = 'releasing'`.execute(trx);
      const offered = await sql`
        UPDATE waitlist_entries SET status = 'offered'
        WHERE id = ${entry.id} AND status = 'waiting'`.execute(trx);
      // Both were read under the same lock, so anything else is a bug: roll everything back.
      if (
        Number(taken.numAffectedRows) !== seatIds.length ||
        Number(offered.numAffectedRows) !== 1
      ) {
        throw new Error(`Waitlist state changed under the lock of section ${section}`);
      }
      return { kind: 'offered', holdId, entryId: entry.id, seatIds };
    }

    const released = await sql`
      UPDATE seats SET status = 'free'
      WHERE event_id = ${eventId} AND section = ${section} AND status = 'releasing'`.execute(trx);
    return { kind: 'released', seats: Number(released.numAffectedRows) };
  }
}

/** Inserts the offer's hold, or nothing if the user has an active hold. Returns its id. */
async function insertOffer(
  trx: DatabaseTransaction,
  eventId: string,
  entry: { id: string; userId: string },
): Promise<string | undefined> {
  const holdId = randomUUID();
  const { rows } = await sql`
    WITH clock AS MATERIALIZED (SELECT clock_timestamp() AS at)
    INSERT INTO holds (id, event_id, user_id, waitlist_entry_id, created_at, expires_at)
    SELECT ${holdId}, ${eventId}, ${entry.userId}, ${entry.id}, clock.at,
           clock.at + interval '10 minutes'
    FROM clock
    ON CONFLICT (event_id, user_id) WHERE status = 'active' DO NOTHING
    RETURNING id`.execute(trx);
  return rows.length === 1 ? holdId : undefined;
}

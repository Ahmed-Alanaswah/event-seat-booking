import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { joinWaitlistRequestSchema, type WaitlistEntryResponse } from '@seat-booking/contracts';
import { sql } from 'kysely';
import { TransactionRunner } from '../../platform/database/transaction-runner.js';
import { ApiError } from '../../platform/http/api-error.js';
import { parseBody } from '../../platform/http/request-input.js';
import { eventNotFound } from '../events/events.service.js';
import { lockSections } from '../seats/section-locks.js';

export const entryNotFound = () =>
  new ApiError(404, 'WAITLIST_ENTRY_NOT_FOUND', 'This waitlist entry does not exist');

@Injectable()
export class WaitlistService {
  constructor(private readonly transactions: TransactionRunner) {}

  /** Adds a waiting entry at the back of the section's queue. One per user and section. */
  join(command: {
    eventId: string;
    userId: string;
    body: unknown;
  }): Promise<WaitlistEntryResponse> {
    const { section, count } = parseBody(joinWaitlistRequestSchema, command.body);
    const { eventId, userId } = command;
    return this.transactions.run(async (trx) => {
      // Serializes joins with releases, so seq order is commit order within the section.
      if ((await lockSections(trx, eventId, [section])).length === 0) throw eventNotFound();
      const entryId = randomUUID();
      const inserted = await sql<{ seq: string }>`
        INSERT INTO waitlist_entries (id, event_id, section, user_id, seat_count)
        VALUES (${entryId}, ${eventId}, ${section}, ${userId}, ${count})
        ON CONFLICT (event_id, section, user_id) WHERE status = 'waiting' DO NOTHING
        RETURNING seq`.execute(trx);
      const seq = inserted.rows[0]?.seq;
      if (seq === undefined) {
        throw new ApiError(
          409,
          'ALREADY_ON_WAITLIST',
          `You are already on the waitlist for section ${section}`,
        );
      }
      const { rows } = await sql<{ position: number }>`
        SELECT count(*)::int AS position FROM waitlist_entries
        WHERE event_id = ${eventId} AND section = ${section} AND status = 'waiting'
          AND seq <= ${seq}`.execute(trx);
      return { entryId, section, count, status: 'waiting', position: rows[0]!.position };
    });
  }

  /** Cancels the caller's own waiting entry. Someone else's entry is reported as not found. */
  async leave(command: { entryId: string; userId: string }): Promise<void> {
    await this.transactions.run(async (trx) => {
      // An entry's event and section never change, so they can be read before the lock.
      const { rows } = await sql<{ eventId: string; section: string; userId: string }>`
        SELECT event_id AS "eventId", section, user_id AS "userId" FROM waitlist_entries
        WHERE id = ${command.entryId}`.execute(trx);
      const entry = rows[0];
      if (!entry || entry.userId !== command.userId) throw entryNotFound();
      await lockSections(trx, entry.eventId, [entry.section]);
      const cancelled = await sql`
        UPDATE waitlist_entries SET status = 'cancelled'
        WHERE id = ${command.entryId} AND status = 'waiting'`.execute(trx);
      if (Number(cancelled.numAffectedRows) !== 1) {
        throw new ApiError(
          409,
          'WAITLIST_ENTRY_NOT_WAITING',
          'This entry has already received an offer or been cancelled',
        );
      }
    });
  }
}

import { Injectable } from '@nestjs/common';
import type { BookingResponse, MeResponse, WaitlistEntryResponse } from '@seat-booking/contracts';
import { sql } from 'kysely';
import { Database } from '../../platform/database/database.js';

@Injectable()
export class ProfileService {
  constructor(private readonly database: Database) {}

  /** One consistent snapshot of the user's hold, bookings and waitlist entries. */
  getProfile(eventId: string, userId: string): Promise<MeResponse> {
    return this.database
      .transaction()
      .setIsolationLevel('repeatable read')
      .setAccessMode('read only')
      .execute(async (trx) => {
        const [hold, bookings, waitlist, clock] = await Promise.all([
          sql<{ holdId: string; seatIds: string[]; expiresAt: Date; fromWaitlist: boolean }>`
            SELECT hold.id AS "holdId",
                   array_agg(claim.seat_id ORDER BY claim.position) AS "seatIds",
                   hold.expires_at AS "expiresAt",
                   hold.waitlist_entry_id IS NOT NULL AS "fromWaitlist"
            FROM holds AS hold
            JOIN hold_seats AS claim ON claim.hold_id = hold.id
            WHERE hold.event_id = ${eventId} AND hold.user_id = ${userId}
              AND hold.status = 'active' AND hold.expires_at > clock_timestamp()
            GROUP BY hold.id`.execute(trx),
          sql<BookingResponse>`
            SELECT booking.id AS "bookingId",
                   array_agg(claim.seat_id ORDER BY claim.position) AS "seatIds"
            FROM bookings AS booking
            JOIN hold_seats AS claim ON claim.hold_id = booking.hold_id
            WHERE booking.event_id = ${eventId} AND booking.user_id = ${userId}
            GROUP BY booking.id
            ORDER BY min(booking.created_at)`.execute(trx),
          sql<WaitlistEntryResponse>`
            SELECT entry.id AS "entryId", entry.section, entry.seat_count::int AS "count",
                   entry.status,
                   CASE WHEN entry.status = 'waiting' THEN (
                     SELECT count(*)::int FROM waitlist_entries AS ahead
                     WHERE ahead.event_id = entry.event_id AND ahead.section = entry.section
                       AND ahead.status = 'waiting' AND ahead.seq <= entry.seq
                   ) END AS position
            FROM waitlist_entries AS entry
            WHERE entry.event_id = ${eventId} AND entry.user_id = ${userId}
              AND entry.status IN ('waiting', 'offered')
            ORDER BY entry.seq`.execute(trx),
          sql<{ now: Date }>`SELECT clock_timestamp() AS now`.execute(trx),
        ]);
        const active = hold.rows[0];
        return {
          activeHold: active ? { ...active, expiresAt: active.expiresAt.toISOString() } : null,
          bookings: bookings.rows,
          waitlist: waitlist.rows,
          serverTime: clock.rows[0]!.now.toISOString(),
        };
      });
  }
}

import { Injectable } from '@nestjs/common';
import type { EventResponse, SeatResponse, Section } from '@seat-booking/contracts';
import { sql } from 'kysely';
import { Database } from '../../platform/database/database.js';
import { ApiError } from '../../platform/http/api-error.js';

export const eventNotFound = () =>
  new ApiError(404, 'EVENT_NOT_FOUND', 'This event does not exist');

@Injectable()
export class EventsService {
  constructor(private readonly database: Database) {}

  async getEvent(eventId: string): Promise<EventResponse> {
    const { rows } = await sql<{
      id: string;
      name: string;
      starts_at: Date;
      timezone: string;
      sections: Section[];
    }>`
      SELECT e.id, e.name, e.starts_at, e.timezone,
             array_agg(s.code ORDER BY s.code) AS sections
      FROM events AS e
      JOIN sections AS s ON s.event_id = e.id
      WHERE e.id = ${eventId}
      GROUP BY e.id`.execute(this.database);
    const event = rows[0];
    if (!event) throw eventNotFound();
    return {
      id: event.id,
      name: event.name,
      startsAt: event.starts_at.toISOString(),
      timezone: event.timezone,
      sections: event.sections,
    };
  }

  /**
   * Seats as the caller sees them. Seats reserved for the waitlist, and seats of a hold that has
   * expired but not been processed yet, are still unavailable, so they are shown as held.
   */
  async getSeats(eventId: string, userId: string): Promise<SeatResponse[]> {
    const { rows } = await sql<SeatResponse>`
      SELECT seat.seat_id AS "seatId", seat.section, seat.row_no AS "row", seat.seat_no AS "number",
             CASE
               WHEN seat.status = 'free' THEN 'free'
               WHEN seat.status = 'booked' THEN 'booked'
               WHEN seat.status = 'held' AND hold.user_id = ${userId}
                    AND hold.expires_at > clock_timestamp() THEN 'mine'
               ELSE 'held'
             END AS status
      FROM seats AS seat
      LEFT JOIN holds AS hold ON hold.id = seat.hold_id
      WHERE seat.event_id = ${eventId}
      ORDER BY seat.section, seat.row_no, seat.seat_no`.execute(this.database);
    if (rows.length === 0) throw eventNotFound();
    return rows;
  }
}

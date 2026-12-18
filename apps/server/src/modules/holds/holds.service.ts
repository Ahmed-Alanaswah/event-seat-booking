import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  createHoldRequestSchema,
  type BookingResponse,
  type HoldResponse,
} from '@seat-booking/contracts';
import { sql } from 'kysely';
import {
  TransactionRunner,
  type DatabaseTransaction,
} from '../../platform/database/transaction-runner.js';
import { ApiError, invalidRequest } from '../../platform/http/api-error.js';
import { jsonOutcome, type HttpOutcome } from '../../platform/http/http-outcome.js';
import { parseBody, parseUuid } from '../../platform/http/request-input.js';
import { IdempotentExecutor } from '../../platform/idempotency/idempotency.js';
import {
  HoldRateLimiter,
  notAdmitted,
  type Admission,
} from '../../platform/rate-limit/hold-rate-limiter.js';
import { eventNotFound } from '../events/events.service.js';
import { lockSections } from '../seats/section-locks.js';
import { releaseHoldSeats } from '../seats/seat-release.js';
import { HoldExpiry } from './hold-expiry.js';
import { endHold, findHoldOwner, holdSeatIds } from './hold-queries.js';

export const holdNotFound = () => new ApiError(404, 'HOLD_NOT_FOUND', 'This hold does not exist');
const holdNotActive = () =>
  new ApiError(409, 'HOLD_NOT_ACTIVE', 'This hold has already been confirmed or cancelled');
const holdExpired = () => new ApiError(409, 'HOLD_EXPIRED', 'This hold has expired');
const activeHoldExists = () =>
  new ApiError(409, 'ACTIVE_HOLD_EXISTS', 'You already hold seats. Confirm or cancel them first.');

/** Thrown inside a transaction to restart it after the user's overdue hold has been expired. */
class OverdueHoldFound extends Error {
  constructor(readonly holdId: string) {
    super('The user has an overdue hold');
  }
}

/** Enough for one overdue hold; more would mean holds keep going overdue, which is a bug. */
const MAX_RESTARTS = 3;

export interface CreateHoldCommand {
  /** As it appeared in the path: not validated yet. */
  eventId: string;
  userId: string;
  body: unknown;
  idempotencyKey: string | undefined;
  /** The rate limiter's decision, if it was taken before the body was parsed. */
  admission: Admission | undefined;
}

export interface HoldCommand {
  holdId: string;
  userId: string;
}

export interface ConfirmHoldCommand extends HoldCommand {
  idempotencyKey: string | undefined;
  /** The parsed request body, if any. Confirm reads nothing from it, but R9 compares it. */
  body: unknown;
}

@Injectable()
export class HoldsService {
  constructor(
    private readonly transactions: TransactionRunner,
    private readonly idempotency: IdempotentExecutor,
    private readonly rateLimiter: HoldRateLimiter,
    private readonly expiry: HoldExpiry,
  ) {}

  async createHold(command: CreateHoldCommand): Promise<HttpOutcome> {
    // Asked once per HTTP request, before any transaction, so retries never count twice.
    // Normally asked already, before the body was parsed: see admitBeforeParsing.
    const admission =
      command.admission ?? (await this.rateLimiter.admit(command.userId, randomUUID()));
    // Counted, but never stored under a key: no event can have this id.
    const eventId = parseUuid(command.eventId);
    if (eventId === undefined) {
      throw admission.kind === 'admitted' ? eventNotFound() : notAdmitted(admission);
    }
    const request = {
      userId: command.userId,
      key: command.idempotencyKey,
      method: 'POST',
      path: `/events/${eventId}/holds`,
      body: command.body,
      admission,
    };
    const valid = { ...command, eventId };

    for (let restart = 0; ; restart++) {
      try {
        return await this.idempotency.execute(request, (trx) => this.insertHold(trx, valid));
      } catch (error) {
        if (!(error instanceof OverdueHoldFound) || restart === MAX_RESTARTS) throw error;
        // Its seats may be in sections this transaction did not lock, so it is expired
        // separately and the request starts again: see "Overdue holds" in coordination.md.
        await this.expiry.expire(error.holdId);
      }
    }
  }

  confirmHold(command: ConfirmHoldCommand): Promise<HttpOutcome> {
    const request = {
      userId: command.userId,
      key: command.idempotencyKey,
      method: 'POST',
      path: `/holds/${command.holdId}/confirm`,
      body: confirmBodyForFingerprint(command.body),
      admission: { kind: 'admitted' } as const,
    };
    return this.idempotency.execute(request, async (trx) => {
      const owner = await this.lockOwnHold(trx, command);
      if (!(await endHold(trx, command.holdId, 'confirmed'))) {
        throw await this.whyNotActive(trx, command.holdId);
      }
      const bookingId = randomUUID();
      await sql`
        INSERT INTO bookings (id, hold_id, event_id, user_id)
        VALUES (${bookingId}, ${command.holdId}, ${owner.eventId}, ${command.userId})`.execute(trx);
      await sql`
        UPDATE seats SET status = 'booked'
        WHERE event_id = ${owner.eventId} AND hold_id = ${command.holdId}`.execute(trx);
      const response: BookingResponse = {
        bookingId,
        seatIds: await holdSeatIds(trx, command.holdId),
      };
      return jsonOutcome(200, response);
    });
  }

  async cancelHold(command: HoldCommand): Promise<void> {
    await this.transactions.run(async (trx) => {
      const owner = await this.lockOwnHold(trx, command);
      // A hold past its deadline is expiring, not cancellable, even if no worker has run yet.
      if (!(await endHold(trx, command.holdId, 'cancelled'))) throw holdNotActive();
      await releaseHoldSeats(trx, owner.eventId, command.holdId);
    });
  }

  private async insertHold(
    trx: DatabaseTransaction,
    { eventId, userId, body }: CreateHoldCommand,
  ): Promise<HttpOutcome> {
    const { seatIds } = parseBody(createHoldRequestSchema, body);
    await lockSections(trx, eventId, seatIds.map(sectionOf));

    const current = await sql<{ id: string; overdue: boolean }>`
      SELECT id, expires_at <= clock_timestamp() AS overdue FROM holds
      WHERE event_id = ${eventId} AND user_id = ${userId} AND status = 'active'`.execute(trx);
    const existing = current.rows[0];
    if (existing?.overdue) throw new OverdueHoldFound(existing.id);
    if (existing) throw activeHoldExists();

    const seats = await sql<{ seat_id: string; status: string }>`
      SELECT seat_id, status FROM seats
      WHERE event_id = ${eventId} AND seat_id = ANY(${seatIds}::text[])`.execute(trx);
    if (seats.rows.length !== seatIds.length) {
      if (!(await eventExists(trx, eventId))) throw eventNotFound();
      throw invalidRequest('Unknown seat id');
    }
    const taken = new Set(
      seats.rows.filter((seat) => seat.status !== 'free').map((s) => s.seat_id),
    );
    if (taken.size > 0) {
      const unavailable = seatIds.filter((seatId) => taken.has(seatId));
      throw new ApiError(
        409,
        'SEAT_UNAVAILABLE',
        `${unavailable.length === 1 ? 'Seat' : 'Seats'} ${unavailable.join(', ')} ${unavailable.length === 1 ? 'is' : 'are'} not free`,
        { unavailable },
      );
    }

    const holdId = randomUUID();
    // The unique index on active holds settles a race with the same user's request for seats in
    // other sections: the later insert waits, then inserts nothing.
    const inserted = await sql<{ expires_at: Date }>`
      WITH clock AS MATERIALIZED (SELECT clock_timestamp() AS at)
      INSERT INTO holds (id, event_id, user_id, created_at, expires_at)
      SELECT ${holdId}, ${eventId}, ${userId}, clock.at, clock.at + interval '10 minutes' FROM clock
      ON CONFLICT (event_id, user_id) WHERE status = 'active' DO NOTHING
      RETURNING expires_at`.execute(trx);
    const hold = inserted.rows[0];
    if (!hold) throw activeHoldExists();

    await sql`
      INSERT INTO hold_seats (hold_id, event_id, seat_id, position)
      SELECT ${holdId}, ${eventId}, seat_id, position::smallint
      FROM unnest(${seatIds}::text[]) WITH ORDINALITY AS requested (seat_id, position)`.execute(
      trx,
    );
    await sql`
      UPDATE seats SET status = 'held', hold_id = ${holdId}
      WHERE event_id = ${eventId} AND seat_id = ANY(${seatIds}::text[])`.execute(trx);

    const response: HoldResponse = {
      holdId,
      seatIds,
      status: 'active',
      expiresAt: hold.expires_at.toISOString(),
    };
    return jsonOutcome(201, response);
  }

  /** Someone else's hold is reported as not found, so that ids reveal nothing. */
  private async lockOwnHold(trx: DatabaseTransaction, { holdId, userId }: HoldCommand) {
    const owner = await findHoldOwner(trx, holdId);
    if (!owner || owner.userId !== userId) throw holdNotFound();
    await lockSections(trx, owner.eventId, owner.sections);
    return owner;
  }

  private async whyNotActive(trx: DatabaseTransaction, holdId: string): Promise<ApiError> {
    const { rows } = await sql<{ status: string }>`
      SELECT status FROM holds WHERE id = ${holdId}`.execute(trx);
    // Still "active" here means it is past its deadline and waiting for a worker.
    return rows[0]?.status === 'active' || rows[0]?.status === 'expired'
      ? holdExpired()
      : holdNotActive();
  }
}

const sectionOf = (seatId: string) => seatId.slice(0, 1);

/**
 * No body, and an empty JSON object (what a client that always sends Content-Type gets), are the
 * same bodyless confirm. Both stay null, the value every confirm was fingerprinted with before
 * bodies were compared, so keys stored by earlier versions still replay.
 */
function confirmBodyForFingerprint(body: unknown): unknown {
  const isEmptyObject =
    typeof body === 'object' &&
    body !== null &&
    !Array.isArray(body) &&
    Object.keys(body).length === 0;
  return body === undefined || isEmptyObject ? null : body;
}

async function eventExists(trx: DatabaseTransaction, eventId: string): Promise<boolean> {
  const { rows } = await sql`SELECT 1 FROM events WHERE id = ${eventId}`.execute(trx);
  return rows.length > 0;
}

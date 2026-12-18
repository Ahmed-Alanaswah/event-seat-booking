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
import { endHold, findHoldOwner, MAX_OVERDUE_RESTARTS, OverdueHoldFound } from './hold-queries.js';

export const holdNotFound = () => new ApiError(404, 'HOLD_NOT_FOUND', 'This hold does not exist');
const holdNotActive = () =>
  new ApiError(409, 'HOLD_NOT_ACTIVE', 'This hold has already been confirmed or cancelled');
const holdExpired = () => new ApiError(409, 'HOLD_EXPIRED', 'This hold has expired');
const activeHoldExists = () =>
  new ApiError(409, 'ACTIVE_HOLD_EXISTS', 'You already hold seats. Confirm or cancel them first.');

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
        if (!(error instanceof OverdueHoldFound) || restart === MAX_OVERDUE_RESTARTS) throw error;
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
      // One statement, because the section locks are held: see insertHold.
      const { rows } = await sql<{ seat_id: string }>`
        WITH booking AS (
          INSERT INTO bookings (id, hold_id, event_id, user_id)
          VALUES (${bookingId}, ${command.holdId}, ${owner.eventId}, ${command.userId})
        ),
        booked AS (
          UPDATE seats SET status = 'booked'
          WHERE event_id = ${owner.eventId} AND hold_id = ${command.holdId}
        )
        SELECT seat_id FROM hold_seats WHERE hold_id = ${command.holdId} ORDER BY position`.execute(
        trx,
      );
      const response: BookingResponse = { bookingId, seatIds: rows.map((row) => row.seat_id) };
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
    await rejectWithoutLocks(trx, eventId, userId, seatIds);
    await lockSections(trx, eventId, seatIds.map(sectionOf));

    // Statements under the section locks are kept few: each one is a round trip during which
    // every request for these sections waits.
    const state = await readHoldRequest(trx, eventId, userId, seatIds);
    if (state.activeHold?.overdue) throw new OverdueHoldFound(state.activeHold.id);
    if (state.activeHold) throw activeHoldExists();
    if (state.found !== seatIds.length) {
      if (!(await eventExists(trx, eventId))) throw eventNotFound();
      throw invalidRequest('Unknown seat id');
    }
    if (state.taken.length > 0) throw seatUnavailable(inRequestOrder(seatIds, state.taken));

    const holdId = randomUUID();
    // The unique index on active holds settles a race with the same user's request for seats in
    // other sections: the later insert waits, then inserts nothing, and so do the claims and the
    // seat update, which take the hold from it.
    const inserted = await sql<{ expires_at: Date }>`
      WITH clock AS MATERIALIZED (SELECT clock_timestamp() AS at),
      hold AS (
        INSERT INTO holds (id, event_id, user_id, created_at, expires_at)
        SELECT ${holdId}, ${eventId}, ${userId}, clock.at, clock.at + interval '10 minutes'
        FROM clock
        ON CONFLICT (event_id, user_id) WHERE status = 'active' DO NOTHING
        RETURNING id, expires_at
      ),
      claims AS (
        INSERT INTO hold_seats (hold_id, event_id, seat_id, position)
        SELECT hold.id, ${eventId}, requested.seat_id, requested.position::smallint
        FROM hold, unnest(${seatIds}::text[]) WITH ORDINALITY AS requested (seat_id, position)
      ),
      held AS (
        UPDATE seats SET status = 'held', hold_id = hold.id
        FROM hold
        WHERE seats.event_id = ${eventId} AND seats.seat_id = ANY(${seatIds}::text[])
      )
      SELECT expires_at FROM hold`.execute(trx);
    const hold = inserted.rows[0];
    if (!hold) throw activeHoldExists();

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

const seatUnavailable = (unavailable: string[]) =>
  new ApiError(
    409,
    'SEAT_UNAVAILABLE',
    `${unavailable.length === 1 ? 'Seat' : 'Seats'} ${unavailable.join(', ')} ${unavailable.length === 1 ? 'is' : 'are'} not free`,
    { unavailable },
  );

/**
 * Refuses, before any section lock, a hold request that is already certain to fail; see
 * "Rejecting a hold without locks" in coordination.md. It only rejects: whatever it lets through
 * is decided again under the locks.
 */
async function rejectWithoutLocks(
  trx: DatabaseTransaction,
  eventId: string,
  userId: string,
  seatIds: string[],
): Promise<void> {
  const state = await readHoldRequest(trx, eventId, userId, seatIds);
  // An overdue hold must be expired first, which may free seats: the locked path does that.
  if (state.activeHold?.overdue) return;
  if (state.activeHold) throw activeHoldExists();
  if (state.found === seatIds.length && state.taken.length > 0) {
    throw seatUnavailable(inRequestOrder(seatIds, state.taken));
  }
}

interface HoldRequestState {
  /** The user's active hold in this event, and whether it is past its deadline. */
  activeHold: { id: string; overdue: boolean } | undefined;
  /** How many of the requested seats exist. */
  found: number;
  /** The requested seats that are not free. */
  taken: string[];
}

/** Everything a hold request is decided on, in one statement. Locks nothing. */
async function readHoldRequest(
  trx: DatabaseTransaction,
  eventId: string,
  userId: string,
  seatIds: string[],
): Promise<HoldRequestState> {
  const { rows } = await sql<{
    activeHoldId: string | null;
    overdue: boolean | null;
    found: number;
    taken: string[];
  }>`
    SELECT active.id AS "activeHoldId", active.overdue,
           requested.found, requested.taken
    FROM (
      SELECT count(*)::int AS found,
             coalesce(array_agg(seat_id) FILTER (WHERE status <> 'free'), '{}') AS taken
      FROM seats
      WHERE event_id = ${eventId} AND seat_id = ANY(${seatIds}::text[])
    ) AS requested
    LEFT JOIN LATERAL (
      SELECT id, expires_at <= clock_timestamp() AS overdue FROM holds
      WHERE event_id = ${eventId} AND user_id = ${userId} AND status = 'active'
    ) AS active ON true`.execute(trx);
  const row = rows[0]!;
  return {
    activeHold: row.activeHoldId ? { id: row.activeHoldId, overdue: row.overdue! } : undefined,
    found: row.found,
    taken: row.taken,
  };
}

const inRequestOrder = (seatIds: string[], subset: string[]) => {
  const wanted = new Set(subset);
  return seatIds.filter((seatId) => wanted.has(seatId));
};

async function eventExists(trx: DatabaseTransaction, eventId: string): Promise<boolean> {
  const { rows } = await sql`SELECT 1 FROM events WHERE id = ${eventId}`.execute(trx);
  return rows.length > 0;
}

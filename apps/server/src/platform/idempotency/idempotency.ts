import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { TransactionRunner, type DatabaseTransaction } from '../database/transaction-runner.js';
import { ApiError } from '../http/api-error.js';
import type { HttpOutcome } from '../http/http-outcome.js';
import type { Admission } from '../rate-limit/hold-rate-limiter.js';

export interface IdempotentRequest {
  userId: string;
  /** The Idempotency-Key header, if the client sent one. */
  key: string | undefined;
  method: string;
  /** The path with its ids filled in, so that one key cannot be reused for another hold. */
  path: string;
  body: unknown;
  /** The rate limiter's decision, made once for this HTTP request before any transaction. */
  admission: Admission;
}

type Work = (trx: DatabaseTransaction) => Promise<HttpOutcome>;

/**
 * Runs a request at most once per (user, key) and replays its first response for 24 hours.
 * See "Rate limit, idempotency and retries" in docs/architecture/coordination.md.
 *
 * The key row, the business change and the stored response commit in one transaction, so they
 * exist together or not at all. A concurrent request with the same key waits on the key row until
 * the first one finishes, then replays its response.
 *
 * Stored: every response the work produced, 2xx and 4xx. Not stored: 429 and 503 (the request was
 * never admitted), 422 (it belongs to a different request) and 5xx (nothing was committed).
 */
@Injectable()
export class IdempotentExecutor {
  constructor(private readonly transactions: TransactionRunner) {}

  async execute(request: IdempotentRequest, work: Work): Promise<HttpOutcome> {
    const { key, admission } = request;
    if (key === undefined) {
      if (admission.kind !== 'admitted') throw notAdmitted(admission);
      return this.transactions.run(work);
    }

    const fingerprint = fingerprintOf(request);
    return this.transactions.run(async (trx) => {
      const existing = await claimKey(trx, request.userId, key, fingerprint);
      if (existing) {
        // An exact repeat changes nothing, so it is answered even over the rate limit.
        if (existing.fingerprint === fingerprint) return existing.outcome;
        if (admission.kind !== 'admitted') throw notAdmitted(admission);
        throw new ApiError(
          422,
          'IDEMPOTENCY_KEY_REUSED',
          'This Idempotency-Key was already used for a different request',
        );
      }
      // Throwing rolls back the claim, so the key stays free for a later attempt.
      if (admission.kind !== 'admitted') throw notAdmitted(admission);

      const outcome = await runKeepingBusinessErrors(trx, work);
      await sql`
        UPDATE idempotency_keys SET status_code = ${outcome.status}, response_body = ${outcome.body}
        WHERE user_id = ${request.userId} AND key = ${key}`.execute(trx);
      return outcome;
    });
  }
}

/** Returns the stored outcome if the key is in use, or undefined if this request now owns it. */
async function claimKey(
  trx: DatabaseTransaction,
  userId: string,
  key: string,
  fingerprint: string,
): Promise<{ fingerprint: string; outcome: HttpOutcome } | undefined> {
  // Inserts the key, or takes over one older than 24 hours. Waits while another transaction
  // holds the same key.
  const claimed = await sql`
    INSERT INTO idempotency_keys (user_id, key, fingerprint)
    VALUES (${userId}, ${key}, ${fingerprint})
    ON CONFLICT (user_id, key) DO UPDATE
      SET fingerprint = EXCLUDED.fingerprint, status_code = NULL, response_body = NULL,
          created_at = clock_timestamp()
      WHERE idempotency_keys.created_at <= clock_timestamp() - interval '24 hours'
    RETURNING 1`.execute(trx);
  if (claimed.rows.length > 0) return undefined;

  const { rows } = await sql<{ fingerprint: string; status_code: number; response_body: string }>`
    SELECT fingerprint, status_code, response_body FROM idempotency_keys
    WHERE user_id = ${userId} AND key = ${key}`.execute(trx);
  const row = rows[0];
  if (!row) throw new Error('Idempotency key vanished while it was being read');
  return {
    fingerprint: row.fingerprint,
    outcome: { status: row.status_code, body: row.response_body },
  };
}

/**
 * A business error such as 409 is a response like any other, so it is stored too. Its partial
 * changes are rolled back to a savepoint, keeping only the key row.
 */
async function runKeepingBusinessErrors(
  trx: DatabaseTransaction,
  work: Work,
): Promise<HttpOutcome> {
  await sql`SAVEPOINT idempotent_work`.execute(trx);
  try {
    return await work(trx);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status >= 500 || error.status === 429) throw error;
    await sql`ROLLBACK TO SAVEPOINT idempotent_work`.execute(trx);
    return { status: error.status, body: JSON.stringify(error.toBody()) };
  }
}

export function notAdmitted(admission: Exclude<Admission, { kind: 'admitted' }>): ApiError {
  if (admission.kind === 'unavailable') {
    return new ApiError(
      503,
      'SERVICE_UNAVAILABLE',
      'Seats cannot be held right now. Please try again shortly.',
    );
  }
  const seconds = admission.retryAfterSeconds;
  return new ApiError(
    429,
    'RATE_LIMITED',
    `Too many hold requests. Try again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`,
    {},
    { 'Retry-After': String(seconds) },
  );
}

/** Same method, path and JSON body, ignoring key order and whitespace. */
function fingerprintOf({ method, path, body }: IdempotentRequest): string {
  return createHash('sha256')
    .update(JSON.stringify([method, path, canonical(body ?? null)]))
    .digest('hex');
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

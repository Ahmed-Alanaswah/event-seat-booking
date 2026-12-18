import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { Database } from '../database/database.js';

const BATCH_SIZE = 500;
const MAX_BATCHES = 10;

/**
 * Deletes idempotency keys older than 24 hours, in bounded batches. A key that a request is
 * reclaiming right now is locked by that request and skipped; the delete checks the age again, so
 * a key reclaimed between selection and deletion survives.
 */
@Injectable()
export class IdempotencyCleanup {
  constructor(private readonly database: Database) {}

  /** Returns how many keys were deleted. */
  async deleteExpired(): Promise<number> {
    let deleted = 0;
    for (let batch = 0; batch < MAX_BATCHES; batch++) {
      const result = await sql`
        DELETE FROM idempotency_keys AS stale
        USING (
          SELECT user_id, key FROM idempotency_keys
          WHERE created_at <= clock_timestamp() - interval '24 hours'
          ORDER BY created_at
          LIMIT ${BATCH_SIZE}
          FOR UPDATE SKIP LOCKED
        ) AS chosen
        WHERE stale.user_id = chosen.user_id AND stale.key = chosen.key
          AND stale.created_at <= clock_timestamp() - interval '24 hours'`.execute(this.database);
      const count = Number(result.numAffectedRows ?? 0);
      deleted += count;
      if (count < BATCH_SIZE) break;
    }
    return deleted;
  }
}

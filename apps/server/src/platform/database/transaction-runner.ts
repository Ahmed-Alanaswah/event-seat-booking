import { Injectable, Logger } from '@nestjs/common';
import type { Transaction } from 'kysely';
import { Database } from './database.js';
import type { DatabaseSchema } from './schema.js';
import { retryTransient } from './transient-retry.js';

export { TransactionContentionError } from './transient-retry.js';

export type DatabaseTransaction = Transaction<DatabaseSchema>;

/**
 * Runs work in a transaction and retries it when PostgreSQL gives up on it for a transient
 * reason; see transient-retry.ts. The work must not have effects outside the database: a retry
 * runs it again.
 */
@Injectable()
export class TransactionRunner {
  private readonly logger = new Logger(TransactionRunner.name);

  constructor(private readonly database: Database) {}

  run<T>(work: (trx: DatabaseTransaction) => Promise<T>): Promise<T> {
    return retryTransient(
      () => this.database.transaction().execute(work),
      (reason, attempt) =>
        this.logger.warn(`Retrying transaction after a ${reason} (attempt ${attempt})`),
    );
  }
}

import { setTimeout as sleep } from 'node:timers/promises';
import { Injectable, Logger } from '@nestjs/common';
import type { Transaction } from 'kysely';
import { Database } from './database.js';
import type { DatabaseSchema } from './schema.js';

export type DatabaseTransaction = Transaction<DatabaseSchema>;

const MAX_ATTEMPTS = 3;

/** PostgreSQL errors after which the whole transaction can safely run again. */
const RETRYABLE_ERRORS: Record<string, string> = {
  '40001': 'serialization failure',
  '40P01': 'deadlock',
  '55P03': 'lock timeout',
};

/**
 * Runs work in a transaction and retries it when PostgreSQL gives up on it for a transient
 * reason. The work must not have effects outside the database: a retry runs it again.
 */
@Injectable()
export class TransactionRunner {
  private readonly logger = new Logger(TransactionRunner.name);

  constructor(private readonly database: Database) {}

  async run<T>(work: (trx: DatabaseTransaction) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.database.transaction().execute(work);
      } catch (error) {
        const reason = RETRYABLE_ERRORS[(error as { code?: string }).code ?? ''];
        if (!reason || attempt === MAX_ATTEMPTS) throw error;
        this.logger.warn(`Retrying transaction after a ${reason} (attempt ${attempt})`);
        await sleep(Math.random() * 50 * attempt);
      }
    }
  }
}

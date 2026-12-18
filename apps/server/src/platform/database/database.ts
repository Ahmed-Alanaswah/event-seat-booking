import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import type { DatabaseSchema } from './schema.js';

export interface DatabaseOptions {
  url: string;
  poolSize: number;
  applicationName: string;
  /** How long a statement may wait for a lock before the transaction is retried. */
  lockTimeoutMs: number;
}

/** The only way to reach PostgreSQL. A class, so NestJS can inject it by type. */
export class Database extends Kysely<DatabaseSchema> {
  constructor(options: DatabaseOptions) {
    const pool = new Pool({
      connectionString: options.url,
      max: options.poolSize,
      application_name: options.applicationName,
      connectionTimeoutMillis: 5_000,
      // A stuck transaction must not hold section locks forever.
      idle_in_transaction_session_timeout: 10_000,
      lock_timeout: options.lockTimeoutMs,
    });
    // An idle connection can drop when PostgreSQL restarts. The pool replaces it, but without
    // this listener Node.js would treat the event as a fatal error.
    pool.on('error', (error) => {
      console.error(`PostgreSQL connection lost: ${error.message}`);
    });
    super({ dialect: new PostgresDialect({ pool }) });
  }
}

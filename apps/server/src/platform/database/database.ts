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

/** How long a request may wait for a pooled connection, or for a new one to open. */
export const CONNECTION_TIMEOUT_MS = 5_000;

/**
 * The messages pg-pool gives when no connection was obtained within connectionTimeoutMillis:
 * every pooled connection stayed busy, or a new one did not open in time. Nothing reached
 * PostgreSQL, so the request can safely be retried. pg-pool sets no error code, so the messages
 * are matched; a unit test pins them to the installed version.
 */
const CONNECTION_TIMEOUT_MESSAGES = new Set([
  'timeout exceeded when trying to connect',
  'Connection terminated due to connection timeout',
]);

export const isConnectionTimeout = (error: unknown): boolean =>
  error instanceof Error && CONNECTION_TIMEOUT_MESSAGES.has(error.message);

/** The only way to reach PostgreSQL. A class, so NestJS can inject it by type. */
export class Database extends Kysely<DatabaseSchema> {
  constructor(options: DatabaseOptions) {
    const pool = new Pool({
      connectionString: options.url,
      max: options.poolSize,
      application_name: options.applicationName,
      connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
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

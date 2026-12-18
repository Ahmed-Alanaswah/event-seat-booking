import { Logger } from '@nestjs/common';

type Fields = Record<string, string | number | boolean | string[] | undefined>;

/**
 * One JSON line per worker event: `{"event": "...", "instance": "worker-1", ...}` inside Nest's
 * JSON log format. Only ids, counts and error codes: never user ids or request bodies.
 */
export class WorkerLog {
  private readonly logger: Logger;

  constructor(
    context: string,
    private readonly instance: string,
  ) {
    this.logger = new Logger(context);
  }

  info(event: string, fields: Fields = {}): void {
    this.logger.log({ event, instance: this.instance, ...fields });
  }

  warn(event: string, fields: Fields = {}): void {
    this.logger.warn({ event, instance: this.instance, ...fields });
  }

  error(event: string, error: unknown, fields: Fields = {}): void {
    this.logger.error({ event, instance: this.instance, ...fields, ...errorFields(error) });
  }
}

/** The message and, for PostgreSQL errors, the SQLSTATE code. Never `detail`, which holds values. */
export function errorFields(error: unknown): Fields {
  if (!(error instanceof Error)) return { error: String(error) };
  const code = (error as { code?: unknown }).code;
  const cause = error.cause instanceof Error ? error.cause.message : undefined;
  return {
    error: error.message,
    errorType: error.name,
    code: typeof code === 'string' ? code : undefined,
    cause,
  };
}

import {
  Catch,
  HttpException,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Response } from 'express';
import { isConnectionTimeout } from '../database/database.js';
import { TransactionContentionError } from '../database/transaction-runner.js';
import { admissionOf, notAdmitted } from '../rate-limit/hold-rate-limiter.js';
import { ApiError } from './api-error.js';

/** Contention clears within seconds: a lock wait is capped at DATABASE_LOCK_TIMEOUT_MS. */
const CONTENTION_RETRY_AFTER_SECONDS = 2;

/** Nothing was written: every attempt was rolled back, or no connection was obtained. */
const busy = () =>
  new ApiError(
    503,
    'SERVICE_UNAVAILABLE',
    'The seats are busy right now. Nothing was changed. Please try again.',
    {},
    { 'Retry-After': String(CONTENTION_RETRY_AFTER_SECONDS) },
  );

/** Turns every failure into { error: { code, message } }. */
@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    let error = this.toApiError(exception);
    // A hold request the limiter refused gets that answer, whatever else is wrong with it (R8).
    const admission = admissionOf(response);
    if (admission && admission.kind !== 'admitted' && error.status < 500) {
      error = notAdmitted(admission);
    }
    response.status(error.status).set(error.headers).json(error.toBody());
  }

  private toApiError(exception: unknown): ApiError {
    if (exception instanceof ApiError) return exception;
    if (exception instanceof TransactionContentionError) {
      // The details stay in the log: the client only needs to know it may try again.
      const cause = exception.cause as { code?: string; message?: string } | undefined;
      this.logger.warn(
        `${exception.message} (PostgreSQL ${cause?.code ?? 'unknown'}: ${cause?.message ?? 'no message'})`,
      );
      return busy();
    }
    if (isConnectionTimeout(exception)) {
      this.logger.warn(
        `No database connection within the pool timeout: ${(exception as Error).message}`,
      );
      return busy();
    }
    // Raised by NestJS itself: no matching route, or a body that is not valid JSON.
    if (exception instanceof HttpException && exception.getStatus() < 500) {
      const status = exception.getStatus();
      return new ApiError(
        status,
        status === 404 ? 'NOT_FOUND' : 'INVALID_REQUEST',
        exception.message,
      );
    }
    this.logger.error(exception instanceof Error ? exception.stack : exception);
    return new ApiError(500, 'INTERNAL_ERROR', 'Something went wrong. Please try again.');
  }
}

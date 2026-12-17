import {
  Catch,
  HttpException,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { ErrorResponse } from '@seat-booking/contracts';
import type { Response } from 'express';
import { ApiError } from './api-error.js';

/** Turns every failure into { error: { code, message } }. */
@Catch()
export class ApiErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const error = this.toApiError(exception);
    const body: ErrorResponse = { error: { code: error.code, message: error.message } };
    host.switchToHttp().getResponse<Response>().status(error.status).json(body);
  }

  private toApiError(exception: unknown): ApiError {
    if (exception instanceof ApiError) return exception;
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

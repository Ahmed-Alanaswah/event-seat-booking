import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import { decodeUserIdHeader, InvalidUserIdError } from '@seat-booking/contracts';
import type { Request } from 'express';
import type { z } from 'zod';
import { ApiError, invalidRequest } from './api-error.js';

/** The caller's X-User-Id, decoded from UTF-8. Answers 400 when it is missing or invalid. */
export const UserId = createParamDecorator((_data: unknown, context: ExecutionContext) => {
  const header = context.switchToHttp().getRequest<Request>().headers['x-user-id'];
  try {
    return decodeUserIdHeader(Array.isArray(header) ? header.join(',') : header);
  } catch (error) {
    if (error instanceof InvalidUserIdError) throw invalidRequest(error.message);
    throw error;
  }
});

export function parseBody<Schema extends z.ZodType>(
  schema: Schema,
  body: unknown,
): z.output<Schema> {
  const result = schema.safeParse(body);
  if (!result.success) throw invalidRequest(result.error.issues[0]?.message ?? 'Invalid request');
  return result.data;
}

/** Printable ASCII, so that keys compare exactly and fit in a log line. */
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,255}$/;

export function parseIdempotencyKey(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  if (!IDEMPOTENCY_KEY.test(header)) {
    throw invalidRequest('Idempotency-Key must be 1 to 255 visible ASCII characters');
  }
  return header;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The id in lower case, or undefined if it is not a UUID. */
export function parseUuid(id: string): string | undefined {
  return UUID.test(id) ? id.toLowerCase() : undefined;
}

/** Ids are UUIDs. Anything else cannot exist, so it is reported as not found. */
export function requireUuid(id: string, notFound: () => ApiError): string {
  const uuid = parseUuid(id);
  if (uuid === undefined) throw notFound();
  return uuid;
}

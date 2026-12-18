import { randomUUID } from 'node:crypto';
import { encodeUserIdHeader, type ErrorResponse } from '@seat-booking/contracts';
import { PROXY_URL } from './stack.js';

export interface ApiResult {
  status: number;
  /** Exact response text, for byte-for-byte comparisons. */
  text: string;
  headers: Headers;
  /** Which API instance answered. */
  instance: string | null;
  json<T = unknown>(): T;
  errorCode(): string | undefined;
}

export interface CallOptions {
  method?: 'GET' | 'POST' | 'DELETE';
  user?: string;
  body?: unknown;
  /** Sent exactly as given, with Content-Type: application/json. Overrides body. */
  rawBody?: string;
  idempotencyKey?: string;
  /** Defaults to nginx. Pass an instance URL to reach one API instance directly. */
  baseUrl?: string;
  signal?: AbortSignal;
}

export async function call(path: string, options: CallOptions = {}): Promise<ApiResult> {
  const headers: Record<string, string> = {};
  if (options.user !== undefined) headers['X-User-Id'] = encodeUserIdHeader(options.user);
  if (options.idempotencyKey !== undefined) headers['Idempotency-Key'] = options.idempotencyKey;
  const body =
    options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${options.baseUrl ?? PROXY_URL}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body,
    signal: options.signal,
  });
  const text = await response.text();
  return {
    status: response.status,
    text,
    headers: response.headers,
    instance: response.headers.get('x-instance-id'),
    json: <T>() => JSON.parse(text) as T,
    errorCode: () => (text ? (JSON.parse(text) as Partial<ErrorResponse>).error?.code : undefined),
  };
}

export const hold = (eventId: string, user: string, seatIds: string[], options: CallOptions = {}) =>
  call(`/events/${eventId}/holds`, { ...options, method: 'POST', user, body: { seatIds } });

export const confirm = (holdId: string, user: string, options: CallOptions = {}) =>
  call(`/holds/${holdId}/confirm`, { ...options, method: 'POST', user });

export const cancel = (holdId: string, user: string, options: CallOptions = {}) =>
  call(`/holds/${holdId}`, { ...options, method: 'DELETE', user });

const createdUsers = new Set<string>();

/** Registers a user id this test file made up, so that disposeTestData can remove its keys. */
export function testUser<T extends string>(userId: T): T {
  createdUsers.add(userId);
  return userId;
}

/** A user id no other test uses, so rate limits and holds never collide between tests. */
export const newUser = (label = 'user') => testUser(`${label}-${randomUUID().slice(0, 8)}`);

/** Every user id registered by this test file. */
export const testUsers = () => [...createdUsers];

export function countBy<T>(items: T[], keyOf: (item: T) => string | number | null | undefined) {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const key = String(keyOf(item));
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

export const joinWaitlist = (
  eventId: string,
  user: string,
  section: string,
  count: number,
  options: CallOptions = {},
) =>
  call(`/events/${eventId}/waitlist`, {
    ...options,
    method: 'POST',
    user,
    body: { section, count },
  });

export const leaveWaitlist = (entryId: string, user: string, options: CallOptions = {}) =>
  call(`/waitlist/${entryId}`, { ...options, method: 'DELETE', user });

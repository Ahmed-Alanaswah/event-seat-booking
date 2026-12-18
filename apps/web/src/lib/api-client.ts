import {
  encodeUserIdHeader,
  USER_ID_HEADER,
  type BookingResponse,
  type ErrorCode,
  type ErrorResponse,
  type EventResponse,
  type HoldResponse,
  type MeResponse,
  type SeatResponse,
  type Section,
  type WaitlistEntryResponse,
} from '@seat-booking/contracts';

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8080';

/** An error response from the API, with its code and, for 429 and 503, the wait in seconds. */
export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly body: ErrorResponse | null,
    readonly retryAfterSeconds: number | null,
  ) {
    super(body?.error.message ?? `Request failed with status ${status}`);
    this.name = 'ApiRequestError';
  }

  get code(): ErrorCode | undefined {
    return this.body?.error.code;
  }
}

/** The request got no answer, so its outcome is unknown: it may or may not have taken effect. */
export class ApiNetworkError extends Error {
  constructor(cause: unknown, message = 'The API could not be reached') {
    super(message, { cause });
    this.name = 'ApiNetworkError';
  }
}

/**
 * A success status arrived, but its body was cut off, was not JSON, or was not the expected
 * answer. The request may have taken effect, so it is an unknown outcome like a network error:
 * repeat it with the same Idempotency-Key, which replays the stored answer.
 */
export class ApiUnreadableResponseError extends ApiNetworkError {
  constructor(
    readonly status: number,
    cause: unknown,
  ) {
    super(cause, `The API answered ${status}, but the answer could not be read`);
    this.name = 'ApiUnreadableResponseError';
  }
}

interface RequestOptions<T> {
  method?: 'GET' | 'POST' | 'DELETE';
  body?: unknown;
  idempotencyKey?: string;
  signal?: AbortSignal;
  /** Checks a successful answer's shape. */
  accept?: (body: unknown) => body is T;
}

/** A response together with the times the request left and its answer arrived. */
export interface Timed<T> {
  data: T;
  sentAt: number;
  receivedAt: number;
}

/**
 * The browser client for the booking API. Works with any user name, Arabic included: fetch only
 * accepts header values of single-byte characters, so the name is sent as its UTF-8 bytes.
 */
export function createApiClient(userId: string, baseUrl = API_URL) {
  const userHeader = encodeUserIdHeader(userId);

  async function request<T>(path: string, options: RequestOptions<T> = {}): Promise<T> {
    const headers: Record<string, string> = { [USER_ID_HEADER]: userHeader };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;

    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method: options.method ?? 'GET',
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: options.signal,
        cache: 'no-store',
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      throw new ApiNetworkError(error);
    }
    if (response.status === 204) return undefined as T;
    let body: unknown = null;
    try {
      body = await response.json();
    } catch (error) {
      if (options.signal?.aborted) throw error;
      // An error answer is still known by its status. A success without its body is not.
      if (response.ok) throw new ApiUnreadableResponseError(response.status, error);
    }
    if (!response.ok) {
      const retryAfter = Number(response.headers.get('Retry-After') ?? Number.NaN);
      throw new ApiRequestError(
        response.status,
        isErrorResponse(body) ? body : null,
        Number.isFinite(retryAfter) ? retryAfter : null,
      );
    }
    if (options.accept && !options.accept(body)) {
      throw new ApiUnreadableResponseError(response.status, new Error('Unexpected answer shape'));
    }
    return body as T;
  }

  async function timed<T>(load: () => Promise<T>): Promise<Timed<T>> {
    const sentAt = Date.now();
    const data = await load();
    return { data, sentAt, receivedAt: Date.now() };
  }

  const event = (eventId: string) => `/events/${encodeURIComponent(eventId)}`;
  const hold = (holdId: string) => `/holds/${encodeURIComponent(holdId)}`;

  return {
    getEvent: (eventId: string, signal?: AbortSignal) =>
      request<EventResponse>(event(eventId), { signal }),
    getSeats: (eventId: string, signal?: AbortSignal) =>
      request<SeatResponse[]>(`${event(eventId)}/seats`, { signal }),
    getMe: (eventId: string, signal?: AbortSignal) =>
      timed(() => request<MeResponse>(`/me?eventId=${encodeURIComponent(eventId)}`, { signal })),
    createHold: (eventId: string, seatIds: string[], idempotencyKey: string) =>
      request<HoldResponse>(`${event(eventId)}/holds`, {
        method: 'POST',
        body: { seatIds },
        idempotencyKey,
        accept: isHoldResponse,
      }),
    confirmHold: (holdId: string, idempotencyKey: string) =>
      request<BookingResponse>(`${hold(holdId)}/confirm`, {
        method: 'POST',
        idempotencyKey,
        accept: isBookingResponse,
      }),
    cancelHold: (holdId: string) => request<void>(hold(holdId), { method: 'DELETE' }),
    joinWaitlist: (eventId: string, section: Section, count: number) =>
      request<WaitlistEntryResponse>(`${event(eventId)}/waitlist`, {
        method: 'POST',
        body: { section, count },
      }),
    leaveWaitlist: (entryId: string) =>
      request<void>(`/waitlist/${encodeURIComponent(entryId)}`, { method: 'DELETE' }),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

function isErrorResponse(body: unknown): body is ErrorResponse {
  return typeof body === 'object' && body !== null && 'error' in body;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'string');

export const isHoldResponse = (body: unknown): body is HoldResponse =>
  isRecord(body) &&
  typeof body.holdId === 'string' &&
  isStringArray(body.seatIds) &&
  body.status === 'active' &&
  typeof body.expiresAt === 'string';

export const isBookingResponse = (body: unknown): body is BookingResponse =>
  isRecord(body) && typeof body.bookingId === 'string' && isStringArray(body.seatIds);

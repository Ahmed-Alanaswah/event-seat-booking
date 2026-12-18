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
  constructor(cause: unknown) {
    super('The API could not be reached', { cause });
    this.name = 'ApiNetworkError';
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'DELETE';
  body?: unknown;
  idempotencyKey?: string;
  signal?: AbortSignal;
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

  async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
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
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const retryAfter = Number(response.headers.get('Retry-After') ?? Number.NaN);
      throw new ApiRequestError(
        response.status,
        isErrorResponse(body) ? body : null,
        Number.isFinite(retryAfter) ? retryAfter : null,
      );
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
      }),
    confirmHold: (holdId: string, idempotencyKey: string) =>
      request<BookingResponse>(`${hold(holdId)}/confirm`, { method: 'POST', idempotencyKey }),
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

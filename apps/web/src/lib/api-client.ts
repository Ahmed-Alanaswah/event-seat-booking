import {
  encodeUserIdHeader,
  USER_ID_HEADER,
  type BookingResponse,
  type ErrorResponse,
  type EventResponse,
  type HoldResponse,
  type MeResponse,
  type SeatResponse,
} from '@seat-booking/contracts';

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8080';

/** An error response from the API, with its code and, for 429, the wait in seconds. */
export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly body: ErrorResponse | null,
    readonly retryAfterSeconds: number | null,
  ) {
    super(body?.error.message ?? `Request failed with status ${status}`);
  }

  get code(): string | undefined {
    return this.body?.error.code;
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'DELETE';
  body?: unknown;
  idempotencyKey?: string;
  signal?: AbortSignal;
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

    const response = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: options.signal,
      cache: 'no-store',
    });
    if (response.status === 204) return undefined as T;
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const retryAfter = response.headers.get('Retry-After');
      throw new ApiRequestError(
        response.status,
        isErrorResponse(body) ? body : null,
        retryAfter === null ? null : Number(retryAfter),
      );
    }
    return body as T;
  }

  const event = (eventId: string) => `/events/${encodeURIComponent(eventId)}`;
  const hold = (holdId: string) => `/holds/${encodeURIComponent(holdId)}`;

  return {
    getEvent: (eventId: string) => request<EventResponse>(event(eventId)),
    getSeats: (eventId: string) => request<SeatResponse[]>(`${event(eventId)}/seats`),
    getMe: (eventId: string) => request<MeResponse>(`/me?eventId=${encodeURIComponent(eventId)}`),
    createHold: (eventId: string, seatIds: string[], idempotencyKey = crypto.randomUUID()) =>
      request<HoldResponse>(`${event(eventId)}/holds`, {
        method: 'POST',
        body: { seatIds },
        idempotencyKey,
      }),
    confirmHold: (holdId: string, idempotencyKey = crypto.randomUUID()) =>
      request<BookingResponse>(`${hold(holdId)}/confirm`, { method: 'POST', idempotencyKey }),
    cancelHold: (holdId: string) => request<void>(hold(holdId), { method: 'DELETE' }),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

function isErrorResponse(body: unknown): body is ErrorResponse {
  return typeof body === 'object' && body !== null && 'error' in body;
}

import { z } from 'zod';
import { MAX_SEATS_PER_HOLD, SEAT_ID_PATTERN, SECTIONS } from './seats.js';
import type { SeatStatus, Section } from './seats.js';

// Requests

export const createHoldRequestSchema = z.object({
  seatIds: z
    .array(z.string().regex(SEAT_ID_PATTERN, 'Unknown seat id'))
    .min(1, 'Choose at least one seat')
    .max(MAX_SEATS_PER_HOLD, `Choose at most ${MAX_SEATS_PER_HOLD} seats`)
    .refine((ids) => new Set(ids).size === ids.length, 'Seat ids must not repeat'),
});
export type CreateHoldRequest = z.infer<typeof createHoldRequestSchema>;

export const joinWaitlistRequestSchema = z.object({
  section: z.enum(SECTIONS),
  count: z.int().min(1).max(MAX_SEATS_PER_HOLD),
});
export type JoinWaitlistRequest = z.infer<typeof joinWaitlistRequestSchema>;

// Responses. Every timestamp is UTC in ISO 8601 format.

export interface EventResponse {
  id: string;
  name: string;
  startsAt: string;
  timezone: string;
  sections: Section[];
}

export interface SeatResponse {
  seatId: string;
  section: Section;
  row: number;
  number: number;
  status: SeatStatus;
}

export interface HoldResponse {
  holdId: string;
  seatIds: string[];
  status: 'active';
  expiresAt: string;
}

export interface BookingResponse {
  bookingId: string;
  seatIds: string[];
}

export interface WaitlistEntryResponse {
  entryId: string;
  section: Section;
  count: number;
  status: 'waiting' | 'offered' | 'cancelled';
  /** 1 is next in line. Null once the entry is no longer waiting. */
  position: number | null;
}

export interface MeResponse {
  activeHold: {
    holdId: string;
    seatIds: string[];
    expiresAt: string;
    fromWaitlist: boolean;
  } | null;
  bookings: BookingResponse[];
  waitlist: WaitlistEntryResponse[];
  /** Database time, so countdowns do not depend on the viewer's clock. */
  serverTime: string;
}

export type DependencyStatus = 'up' | 'down';

export interface HealthResponse {
  status: 'ok' | 'degraded';
  database: DependencyStatus;
  redis: DependencyStatus;
  instance: string;
}

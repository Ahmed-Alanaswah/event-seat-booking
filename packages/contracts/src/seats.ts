export const SECTIONS = ['A', 'B', 'C', 'D', 'E'] as const;
export type Section = (typeof SECTIONS)[number];

export const ROWS_PER_SECTION = 10;
export const SEATS_PER_ROW = 10;
export const MAX_SEATS_PER_HOLD = 6;

/** Seat status as users see it. Seats reserved for the waitlist are reported as "held". */
export const SEAT_STATUSES = ['free', 'held', 'booked', 'mine'] as const;
export type SeatStatus = (typeof SEAT_STATUSES)[number];

/** Matches A-1-1 to E-10-10. */
export const SEAT_ID_PATTERN = /^[A-E]-(?:10|[1-9])-(?:10|[1-9])$/;

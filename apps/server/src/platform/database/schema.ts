import type { ColumnType, Generated, GeneratedAlways } from 'kysely';

// Mirrors migrations/*.sql, which are the source of truth.

type CreatedAt = ColumnType<Date, Date | undefined, never>;

export interface EventsTable {
  id: string;
  name: string;
  starts_at: Date;
  timezone: string;
  created_at: CreatedAt;
}

export interface SectionsTable {
  event_id: string;
  code: string;
}

export interface SeatsTable {
  event_id: string;
  section: string;
  row_no: number;
  seat_no: number;
  seat_id: GeneratedAlways<string>;
  status: Generated<'free' | 'held' | 'booked' | 'releasing'>;
  hold_id: string | null;
}

export interface HoldsTable {
  id: string;
  event_id: string;
  user_id: string;
  status: Generated<'active' | 'confirmed' | 'expired' | 'cancelled'>;
  waitlist_entry_id: string | null;
  created_at: Date;
  expires_at: Date;
  ended_at: Date | null;
}

export interface HoldSeatsTable {
  hold_id: string;
  event_id: string;
  seat_id: string;
  position: number;
  /** Follows the hold's status through a cascading foreign key. Never written directly. */
  is_open: ColumnType<boolean, never, never>;
}

export interface BookingsTable {
  id: string;
  hold_id: string;
  event_id: string;
  user_id: string;
  created_at: CreatedAt;
}

export interface WaitlistEntriesTable {
  id: string;
  seq: GeneratedAlways<string>;
  event_id: string;
  section: string;
  user_id: string;
  seat_count: number;
  status: Generated<'waiting' | 'offered' | 'cancelled'>;
  created_at: CreatedAt;
}

export interface IdempotencyKeysTable {
  user_id: string;
  key: string;
  fingerprint: string;
  status_code: number | null;
  response_body: string | null;
  created_at: CreatedAt;
}

export interface DatabaseSchema {
  events: EventsTable;
  sections: SectionsTable;
  seats: SeatsTable;
  holds: HoldsTable;
  hold_seats: HoldSeatsTable;
  bookings: BookingsTable;
  waitlist_entries: WaitlistEntriesTable;
  idempotency_keys: IdempotencyKeysTable;
}

-- Holds, the seats they claim, and bookings.
--
-- Generated columns below repeat a status in the form another table needs, so that foreign
-- keys can tie the tables together. PostgreSQL maintains them; they cannot drift.

CREATE TABLE holds (
  id                uuid             PRIMARY KEY,
  event_id          uuid             NOT NULL REFERENCES events (id),
  user_id           text COLLATE "C" NOT NULL CHECK (char_length(user_id) BETWEEN 1 AND 50),
  status            text             NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'confirmed', 'expired', 'cancelled')),
  waitlist_entry_id uuid,
  created_at        timestamptz      NOT NULL,
  expires_at        timestamptz      NOT NULL,
  ended_at          timestamptz,

  -- An active or confirmed hold owns its seats.
  is_open           boolean NOT NULL
    GENERATED ALWAYS AS (status IN ('active', 'confirmed')) STORED,
  seat_status       text
    GENERATED ALWAYS AS (CASE status WHEN 'active' THEN 'held' WHEN 'confirmed' THEN 'booked' END) STORED,
  confirmed_hold_id uuid
    GENERATED ALWAYS AS (CASE WHEN status = 'confirmed' THEN id END) STORED,
  offer_entry_status text
    GENERATED ALWAYS AS (CASE WHEN waitlist_entry_id IS NOT NULL THEN 'offered' END) STORED,

  CONSTRAINT holds_last_ten_minutes CHECK (expires_at - created_at = interval '10 minutes'),
  CONSTRAINT holds_ended_at_when_ended CHECK ((status = 'active') = (ended_at IS NULL)),
  CONSTRAINT holds_end_on_the_right_side_of_expiry CHECK (
    CASE status
      WHEN 'confirmed' THEN ended_at < expires_at
      WHEN 'cancelled' THEN ended_at < expires_at
      WHEN 'expired'   THEN ended_at >= expires_at
      ELSE true
    END
  ),
  CONSTRAINT holds_one_offer_per_entry UNIQUE (waitlist_entry_id),
  CONSTRAINT holds_offer_matches_entry
    FOREIGN KEY (waitlist_entry_id, event_id, user_id, offer_entry_status)
    REFERENCES waitlist_entries (id, event_id, user_id, status) DEFERRABLE INITIALLY DEFERRED,

  -- Targets for the foreign keys of seats, hold_seats and bookings.
  UNIQUE (id, event_id, is_open),
  UNIQUE (id, event_id, seat_status),
  UNIQUE (id, event_id, user_id, status)
);

CREATE UNIQUE INDEX holds_one_active_per_user ON holds (event_id, user_id) WHERE status = 'active';
CREATE INDEX holds_due ON holds (expires_at) WHERE status = 'active';

ALTER TABLE waitlist_entries ADD CONSTRAINT waitlist_offered_has_hold
  FOREIGN KEY (offered_entry_id) REFERENCES holds (waitlist_entry_id) DEFERRABLE INITIALLY DEFERRED;

-- The seats of each hold. Rows are kept after the hold ends.
CREATE TABLE hold_seats (
  hold_id  uuid             NOT NULL,
  event_id uuid             NOT NULL,
  seat_id  text COLLATE "C" NOT NULL,
  position smallint         NOT NULL CHECK (position BETWEEN 1 AND 6),
  is_open  boolean          NOT NULL DEFAULT true,
  open_hold_id uuid GENERATED ALWAYS AS (CASE WHEN is_open THEN hold_id END) STORED,

  PRIMARY KEY (hold_id, event_id, seat_id),
  UNIQUE (hold_id, position),
  FOREIGN KEY (event_id, seat_id) REFERENCES seats (event_id, seat_id),
  -- is_open always equals the hold's own value: ending a hold closes its claims.
  CONSTRAINT hold_seats_follow_hold
    FOREIGN KEY (hold_id, event_id, is_open)
    REFERENCES holds (id, event_id, is_open) ON UPDATE CASCADE,
  CONSTRAINT hold_seats_open_claim_owns_seat
    FOREIGN KEY (event_id, seat_id, open_hold_id)
    REFERENCES seats (event_id, seat_id, hold_id) DEFERRABLE INITIALLY DEFERRED
);

-- R1: a seat belongs to at most one active hold or booking.
CREATE UNIQUE INDEX hold_seats_one_open_claim ON hold_seats (event_id, seat_id) WHERE is_open;

ALTER TABLE seats
  ADD CONSTRAINT seats_owner_has_claim
    FOREIGN KEY (hold_id, event_id, seat_id)
    REFERENCES hold_seats (hold_id, event_id, seat_id) DEFERRABLE INITIALLY DEFERRED,
  ADD CONSTRAINT seats_status_matches_hold
    FOREIGN KEY (hold_id, event_id, status)
    REFERENCES holds (id, event_id, seat_status) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE bookings (
  id          uuid             PRIMARY KEY,
  hold_id     uuid             NOT NULL UNIQUE,
  event_id    uuid             NOT NULL,
  user_id     text COLLATE "C" NOT NULL,
  hold_status text             NOT NULL GENERATED ALWAYS AS ('confirmed') STORED,
  created_at  timestamptz      NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT bookings_hold_is_confirmed
    FOREIGN KEY (hold_id, event_id, user_id, hold_status)
    REFERENCES holds (id, event_id, user_id, status) DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX bookings_by_user ON bookings (event_id, user_id);

ALTER TABLE holds ADD CONSTRAINT holds_confirmed_has_booking
  FOREIGN KEY (confirmed_hold_id) REFERENCES bookings (hold_id) DEFERRABLE INITIALLY DEFERRED;

-- A hold leaves "active" once, and an entry leaves "waiting" once.
CREATE FUNCTION keep_final_status() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% % is already %', TG_TABLE_NAME, OLD.id, OLD.status
    USING ERRCODE = 'check_violation', CONSTRAINT = 'keep_final_status';
END
$$;

CREATE TRIGGER keep_final_status BEFORE UPDATE ON holds
  FOR EACH ROW WHEN (OLD.status <> 'active' AND NEW.status <> OLD.status)
  EXECUTE FUNCTION keep_final_status();
CREATE TRIGGER keep_final_status BEFORE UPDATE ON waitlist_entries
  FOR EACH ROW WHEN (OLD.status <> 'waiting' AND NEW.status <> OLD.status)
  EXECUTE FUNCTION keep_final_status();

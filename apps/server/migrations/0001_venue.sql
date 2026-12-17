-- The venue: events, their sections and their seats.

CREATE TABLE events (
  id         uuid        PRIMARY KEY,
  name       text        NOT NULL CHECK (name <> ''),
  starts_at  timestamptz NOT NULL,
  timezone   text        NOT NULL CHECK (timezone <> ''),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One row per section. Locking this row is how writers coordinate:
-- see docs/architecture/coordination.md.
CREATE TABLE sections (
  event_id uuid             NOT NULL REFERENCES events (id),
  code     text COLLATE "C" NOT NULL CHECK (code ~ '^[A-E]$'),
  PRIMARY KEY (event_id, code)
);

CREATE TABLE seats (
  event_id uuid             NOT NULL,
  section  text COLLATE "C" NOT NULL,
  row_no   smallint         NOT NULL CHECK (row_no BETWEEN 1 AND 10),
  seat_no  smallint         NOT NULL CHECK (seat_no BETWEEN 1 AND 10),
  seat_id  text COLLATE "C" NOT NULL
    GENERATED ALWAYS AS (section || '-' || row_no::text || '-' || seat_no::text) STORED,

  -- "releasing": reserved for the waitlist until a worker has decided. Shown to users as held.
  status   text             NOT NULL DEFAULT 'free'
    CHECK (status IN ('free', 'held', 'booked', 'releasing')),
  hold_id  uuid,

  PRIMARY KEY (event_id, seat_id),
  FOREIGN KEY (event_id, section) REFERENCES sections (event_id, code),
  CONSTRAINT seats_owned_when_taken
    CHECK ((status IN ('held', 'booked')) = (hold_id IS NOT NULL)),
  -- Target for hold_seats_open_claim_owns_seat.
  UNIQUE (event_id, seat_id, hold_id)
);

CREATE INDEX seats_releasing ON seats (event_id, section) WHERE status = 'releasing';

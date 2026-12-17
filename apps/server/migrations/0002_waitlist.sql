-- Requests for seats in a section, served in the order of seq.

CREATE TABLE waitlist_entries (
  id         uuid             PRIMARY KEY,
  seq        bigint           NOT NULL GENERATED ALWAYS AS IDENTITY UNIQUE,
  event_id   uuid             NOT NULL,
  section    text COLLATE "C" NOT NULL,
  user_id    text COLLATE "C" NOT NULL CHECK (char_length(user_id) BETWEEN 1 AND 50),
  seat_count smallint         NOT NULL CHECK (seat_count BETWEEN 1 AND 6),
  status     text             NOT NULL DEFAULT 'waiting'
    CHECK (status IN ('waiting', 'offered', 'cancelled')),
  created_at timestamptz      NOT NULL DEFAULT clock_timestamp(),

  -- Set only while offered, so a foreign key can require the offer to exist.
  offered_entry_id uuid GENERATED ALWAYS AS (CASE WHEN status = 'offered' THEN id END) STORED,

  FOREIGN KEY (event_id, section) REFERENCES sections (event_id, code),
  -- Target for holds_offer_matches_entry.
  UNIQUE (id, event_id, user_id, status)
);

CREATE UNIQUE INDEX waitlist_one_waiting_entry
  ON waitlist_entries (event_id, section, user_id) WHERE status = 'waiting';
CREATE INDEX waitlist_queue ON waitlist_entries (event_id, section, seq) WHERE status = 'waiting';
CREATE INDEX waitlist_by_user ON waitlist_entries (event_id, user_id);

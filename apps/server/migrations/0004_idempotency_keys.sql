-- First responses, replayed when a client repeats a request with the same key.

CREATE TABLE idempotency_keys (
  user_id       text COLLATE "C" NOT NULL CHECK (char_length(user_id) BETWEEN 1 AND 50),
  key           text COLLATE "C" NOT NULL CHECK (char_length(key) BETWEEN 1 AND 255),
  -- Hash of method, path and body, to recognise the same key on a different request.
  fingerprint   text             NOT NULL,
  -- Both are null only inside the transaction that claimed the key.
  status_code   smallint         CHECK (status_code BETWEEN 200 AND 499 AND status_code <> 429),
  -- text, not jsonb: jsonb reorders keys, and a replay must be identical.
  response_body text,
  created_at    timestamptz      NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (user_id, key),
  CHECK ((status_code IS NULL) = (response_body IS NULL))
);

CREATE INDEX idempotency_keys_by_age ON idempotency_keys (created_at);

# Coordination strategy

How concurrent operations on seats, holds and waitlists stay correct. The booking engine
(Phase 3) and the workers (Phase 4) must follow this document. The schema already enforces the
parts marked "database".

## The rule

> Every transaction that changes a seat, a hold or a waitlist entry first locks **every
> section it affects**, in section-code order, before it reads the state it will decide on.

The lock is the section's row: `SELECT … FROM sections … ORDER BY code FOR NO KEY UPDATE`.
Reads for display (`GET` endpoints) take no locks.

This replaces the Phase 1 proposal, in which only allocation and waitlist joins locked the
section. That left gaps: a seat released during an allocation pass could be missed, and a
waitlist join could slip between a cancel's "is anyone waiting?" check and its commit.

## Lock order

```text
1. idempotency key row     (only for requests that carry a key)
2. section rows            (all affected sections, sorted by code, in one statement)
3. active-hold index entry (implicit: inserting a hold for a user)
```

| Operation | Key | Sections | Inserts an active hold |
|-----------|-----|----------|------------------------|
| Create hold | if sent | sections of the requested seats | yes |
| Confirm | if sent | sections of the hold | no |
| Cancel | | sections of the hold | no |
| Expire | | sections of the hold | no |
| Allocate one offer | | the one section being allocated | yes |
| Join waitlist | | the one section | no |
| Leave waitlist | | the entry's section | no |

Seat, hold, booking and entry rows need no separate lock order. They are only written by a
transaction that already holds the section locks covering them, so nobody else can be
holding those rows.

**Finding the sections without breaking the order.** A hold's seats never change, so its
sections can be read without a lock. The hold's *status* is read again after the locks are held.

## Why this cannot deadlock

A deadlock needs a cycle of transactions, each waiting for something another one holds.

- **Sections** are locked in one sorted statement, and never again later in the transaction.
- **Key rows** come first. Only requests from the same user with the same key share one, and the
  transaction holding it goes on to wait only for sections. Workers never touch key rows.
- **The active-hold index** (`holds_one_active_per_user`) can make an insert wait for another
  uncommitted insert for the same user. It is the last lock taken: the inserting transaction
  then only writes rows it already covers and commits. Whoever is being waited for is therefore
  not waiting for anything.
- **Foreign keys** take `FOR KEY SHARE` on parent rows. The section lock is
  `FOR NO KEY UPDATE`, which does not conflict with it, so foreign-key checks never wait on a
  section. No transaction updates event rows. Other parents (holds, claims, entries, seats) are
  already covered by the section locks.
- **Deferred constraints** run at commit and read only rows covered by those locks.

Deadlock (`40P01`) and lock-timeout (`55P03`) errors are still retried, as a safety net.

## Overdue holds

A hold past `expires_at` that no worker has processed yet is ended by `expireHold(holdId)`, in
**its own transaction**, following the same rule. Three callers use it:

- the worker's expiry loop;
- hold creation, when the user's own previous hold is overdue;
- allocation, when the next waiting user's hold is overdue.

The last two must not expire it inside their own transaction, because its seats may be in
sections they have not locked, and adding a section lock late would break the order. They
roll back, call `expireHold`, and start again (at most 3 times). Ending an overdue hold is
always valid, so it does no harm if the caller then fails.

## Waitlist priority

- Ending a hold releases its seats, section by section. If anyone is waiting in that section the
  seats become `releasing`, otherwise `free`. Joins take the same lock, so this check is exact.
- `releasing` seats are not free. An ordinary hold request gets `SEAT_UNAVAILABLE` for them.
- Allocation locks one section, reads `free` and `releasing` seats and the waiting entries in
  `seq` order, and tries the first entry that fits. Joins are serialized by the section lock,
  so `seq` order is the order in which joins committed.
- The offer is inserted with
  `INSERT INTO holds … ON CONFLICT (event_id, user_id) WHERE status = 'active' DO NOTHING`. No
  row inserted means the user already has an active hold: nothing was written, so allocation
  simply tries the next entry in the same transaction. The skipped entry keeps its place.
- Each transaction creates at most one offer. When no entry fits, the pass turns the remaining
  `releasing` seats to `free`.

## Section locks or one event lock?

One lock on the event row was considered. It is simpler: no sorting, no separate step for
overdue holds, and every invariant follows from there being a single writer.

| | Event lock | Section locks (chosen) |
|---|---|---|
| Correctness | One writer at a time | Same guarantee per section, given the rule above |
| Parallel writes | None | Up to one per section |
| Unit of waitlist priority | Wider than needed | Exactly the section, as R7 defines it |
| Extra care | None | Sorted locking, overdue holds in their own transaction |

Section locks were chosen because R7 is defined per section and the extra care sits in two
small functions. The gain is limited: there are only 5 sections, and a request for seats in
several sections locks all of them. At 50,000 seats, section locks would be the first
bottleneck, and the next step would be finer lock groups such as blocks of rows.

## Clock

- The database clock decides. `now()` is fixed when a transaction starts, so a transaction that
  waited for a lock would see an old time. Decisions use `clock_timestamp()`.
- The clock is read in a **separate statement after** the locks are held. Reading it in the
  locking statement itself does not work: measured on PostgreSQL 18, after an 800 ms wait that
  value was already 814 ms old.
- Each decision reads the clock once and uses that value for both the comparison and
  `ended_at`. Confirm, cancel and expiry share one statement for this, `endHold` in
  `apps/server/src/modules/holds/hold-queries.ts`: confirm and cancel need `clock < expires_at`,
  expiry needs `clock >= expires_at`. The database rejects a confirm or cancel *recorded* at or
  after `expires_at`, and an expiry recorded before it. It cannot tell whether the recorded time
  is true: that `ended_at` is the real clock is guaranteed by `endHold`, not by the schema.
- The expiry scan may use `now()`. It takes no locks, can only be late and never early, and
  unlike `clock_timestamp()` it can use the index.

## Rate limit, idempotency and retries

Redis is not rolled back with PostgreSQL, so the limiter runs **once per HTTP request, before
any transaction opens**. Transaction retries happen inside that step and never reach Redis.

1. Give the HTTP request an attempt id and ask the limiter: admitted or rejected. This happens in
   Express middleware (`admitBeforeParsing`), ahead of the body parser and of path validation,
   so a hold request with malformed JSON, a malformed event id or a malformed Idempotency-Key is
   counted too. When the limiter refused the request, any client error it would have got is
   answered with that refusal (429, or 503 without Redis) instead.
2. No idempotency key: rejected means 429, admitted means run the transaction.
3. With a key, open the transaction and claim the key row. A concurrent request with the same
   key waits here until the first one finishes.

| Key row | Admitted | Over the limit |
|---------|----------|----------------|
| New | do the work, store the response, commit | roll back, 429 (not stored) |
| Exists, same request | replay the stored response | replay the stored response |
| Exists, different request | 422 | 429 |

- The limiter script ignores an attempt id it has already recorded. This matters because the
  Redis client resends a command when its connection drops before the reply arrives.
- Redis commands have a 250 ms timeout. If Redis does not answer, the limit cannot be checked
  across instances, so it fails closed: a new hold request gets 503 `SERVICE_UNAVAILABLE`. A
  keyed request is treated as in the "Over the limit" column, except that the answer is 503
  instead of 429: an exact repeat is still replayed, because it changes nothing.
- Stored under a key: every response the work produced (200, 201, 400, 404, 409). Not stored: 429
  and 503 (never admitted), 422 (it belongs to another request) and 5xx (nothing was committed).
  A stored 4xx keeps only the key row: the work runs inside a savepoint that is rolled back first.
- The key, the business change and the stored response commit in one transaction. A crash before
  the commit leaves none of them, so a retry runs the request afresh; a crash after it leaves all
  three, so a retry replays.
- Keys last 24 hours. A claim takes over a row older than that in the same statement.
- Only `POST /events/:id/holds` is limited.
- **Not counted**, because they happen before the API knows who is asking or what is asked:
  requests without a valid `X-User-Id` (400, there is no user to count them against), requests
  nginx refuses before they reach an instance (malformed HTTP, oversized headers, bodies over its
  1 MB limit), CORS preflights, and other methods or paths. A JSON body over the API's own
  100 kB limit does reach the API, and is counted.
- Requests answered before the idempotency step (malformed JSON, malformed event id, malformed
  key) are counted but never stored under a key: there is no valid request to store.
- When all 3 attempts of a transaction fail for a transient reason (lock timeout, deadlock,
  serialization failure), the API answers 503 `SERVICE_UNAVAILABLE` with `Retry-After: 2`.
  Every attempt was rolled back, so no hold, claim, booking or key row was written, and the same
  key can be used again. The PostgreSQL error is logged; the client sees a generic message.
  Other database errors are never retried.

## Enforced by the database

These hold whatever writes to the database, the API or anything else.

| Invalid state | Prevented by |
|---------------|--------------|
| A seat with two open claims | `hold_seats_one_open_claim` |
| Two active holds for one user | `holds_one_active_per_user` |
| A hold whose recorded deadline is not 10 minutes after its recorded start | `holds_last_ten_minutes` |
| A confirm or cancel *recorded* at or after the deadline, an expiry recorded before it | `holds_end_on_the_right_side_of_expiry` |
| A finished hold or entry changing status again | `keep_final_status` trigger |
| A `held` seat without an active hold, or `booked` without a confirmed one | `seats_status_matches_hold` |
| A seat pointing to a hold that does not claim it, or the reverse | `seats_owner_has_claim`, `hold_seats_open_claim_owns_seat` |
| A claim staying open after its hold ended, or closing early | `hold_seats_follow_hold` |
| More than 6 seats in a hold | `hold_seats.position` check and unique constraint |
| A booking without a confirmed hold, or the reverse | `bookings_hold_is_confirmed`, `holds_confirmed_has_booking` |
| Two offers for one entry | `holds_one_offer_per_entry` |
| An offer for someone else's entry, or `offered` without a hold | `holds_offer_matches_entry`, `waitlist_offered_has_hold` |
| Rows of different events mixed together | `event_id` is part of every foreign key above |

Constraints that tie two tables together are checked at commit, so a transaction can update
the tables in any order.

## Enforced by the application only

The API keeps these, and tests cover them, but the schema accepts a writer that breaks them.
Rollback-only probes against PostgreSQL confirmed the first two.

- **A hold has at least one seat.** An active hold with no claims can be inserted directly.
- **Recorded times are the database clock.** `created_at` and `ended_at` are values the writer
  supplies. A direct writer can confirm a hold long after its deadline by recording an earlier
  `ended_at`; the API cannot, because `endHold` takes both from one `clock_timestamp()` read.
- FIFO order of the waitlist, that an offer's section and seat count match its entry, and seat
  adjacency.

Closing the first two in the schema was considered and not done. An "at least one claim" check
needs a deferred constraint trigger across two tables. Stamping `ended_at` in a trigger would
record a later instant than the one `endHold` compared with `expires_at`, so a confirm accepted
just before the deadline could then violate the check constraint: it would trade a guarantee
against unsupported writers for a failure of R5 in the API. The API is the only supported writer.

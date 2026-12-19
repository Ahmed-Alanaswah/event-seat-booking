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
| Allocate one offer | | the one section being allocated (`SKIP LOCKED`) | yes |
| Join waitlist | | the one section | no |
| Leave waitlist | | the entry's section | no |
| Clean up old keys | expired keys only (`SKIP LOCKED`) | none | no |

Seat, hold, booking and entry rows need no separate lock order. They are only written by a
transaction that already holds the section locks covering them, so nobody else can be
holding those rows.

**Finding the sections without breaking the order.** A hold's seats never change, so its
sections can be read without a lock. The hold's *status* is read again after the locks are held.

## Rejecting a hold without locks

A hold request that is certain to fail changes nothing, so it does not need the section locks.
Before locking, hold creation reads, in one unlocked statement, the user's active hold and the
requested seats:

- an active hold that is not overdue: `409 ACTIVE_HOLD_EXISTS`;
- otherwise, if every requested seat exists and any of them is not `free`: `409 SEAT_UNAVAILABLE`;
- anything else (all free, an overdue hold, an unknown seat or event): lock and decide as usual.

The answer is correct at the moment of that read, which is a moment inside the request, so
it is linearizable. The answer and its precedence match what the locked path would have
returned at that moment. The read only ever *rejects*. A request it lets through is decided again under the
locks, so a seat that was free in the unlocked read but taken by the time the locks are held
still gets `SEAT_UNAVAILABLE`. With a key, the rejection is stored like any other 409.

Why: under a burst, most hold requests ask for seats that are already gone. Measured at
`8023b3e` during the 1,000-user load run, 32 of 40 API connections were waiting in
PostgreSQL's lock queue at a time while about 2.5 did work. A request for seats in several
sections holds the first sections while it waits for the others, so locked requests ran
nearly one at a time. Nearly two thirds of the requests (775 of 1,225 in one run) ended in
`SEAT_UNAVAILABLE`, and each of them waited its turn for the locks. Connections
behind them waited more than the pool's 5-second checkout limit and failed. Halving the pool
to 6 per instance did not change the drain time, because the lock, not the pool, sets the
rate. See "Database connections" below for the checkout limit itself.

**Few statements under the locks.** Every statement sent while section locks are held is a
client round trip during which everyone else waiting for those sections waits too. Hold creation
reads the user's active hold and the seats in one statement, and inserts the hold, its claims and
the seat updates in one statement. A confirm books and reads the seat list in one statement
after `endHold`. The lock order, the decisions and the clock reads are unchanged.

## Database connections

| Process | Pool | Count | Connections |
|---------|------|-------|-------------|
| API | `DATABASE_POOL_SIZE`, default 20 | 2 | 40 |
| Worker | `DATABASE_POOL_SIZE`, default 5 | 2 | 10 |
| Migration (exits after the seed) | 2 | 1 | 2 |

That is 52 of PostgreSQL's default `max_connections` of 100, which leaves room for the test
worker, the tests' own pools and `psql`. More API connections would not raise throughput,
because writes are bounded by the section locks, not by connections.

A request waits at most 5 seconds (`connectionTimeoutMillis`) for a pooled connection. If none
frees up in that time, nothing has been sent to PostgreSQL. The API answers
`503 SERVICE_UNAVAILABLE` with `Retry-After: 2`, as for a transaction that lost its lock waits,
so the client can retry with the same Idempotency-Key. A connection that cannot be opened in
time is answered the same way.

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

- Ending a hold releases its seats, section by section, under that section's lock. If nobody is
  waiting in the section, its seats become `free`. If anyone is waiting, the released seats
  **and every other free seat of the section** become `releasing`. Joins take the same lock, so
  "is anyone waiting?" is exact.
- Why the whole section: an entry may fit only by combining released seats with seats that
  were already free. If those stayed `free`, an ordinary hold could take them before the worker
  runs, and the first fitting entry would be bypassed. Reserving the complete candidate set at
  release time closes that window without any check in the hold path.
- `releasing` seats are not free. An ordinary hold request gets `SEAT_UNAVAILABLE` for them, and
  the seat map shows them as `held`, so what the map shows and what a hold gets always agree.
- `releasing` seats are also the durable record of pending work: a section with any of them
  needs an allocation pass. Nothing else has to be queued, and a crash loses nothing.
- An allocation pass is one transaction on one section. It locks the section, reads its
  `releasing` seats and its waiting entries in `seq` order, and serves the first entry that
  fits and is eligible. Joins are serialized by the section lock, so `seq` order is the order
  in which joins committed.
  - **Does not fit** (more seats than are `releasing`): skipped; a later, smaller entry may be
    served. The skipped entry keeps its place.
  - **The user has an active hold** that is not overdue: skipped, keeps its place, and is
    considered again at the next release in that section (the approved policy).
  - **The user's active hold is overdue:** the pass rolls back, expires that hold in its own
    transaction (see "Overdue holds"), and starts again. An overdue hold is not a reason to skip.
  - The offer is inserted with
    `INSERT INTO holds … ON CONFLICT (event_id, user_id) WHERE status = 'active' DO NOTHING`. If
    the same user's hold or offer is being inserted in another section, this waits for it. No
    row inserted means that hold committed: the user is skipped as above. A lock timeout is not
    a skip: it aborts the transaction, which is retried as a whole.
- The pass creates at most one offer, then commits. Further passes serve further entries from
  the remaining `releasing` seats. A pass that serves nobody turns every remaining `releasing`
  seat of the section to `free`, so a section without a fitting entry goes back on sale at once.
- **Seat choice:** the first run of consecutive seats in one row, by row then seat number;
  otherwise the first seats in that order. Deterministic, so a retried pass picks the same seats.
- Joining the waitlist does not trigger a pass. An entry is served when seats are released, as
  R7 describes; while seats are plainly free, the user can hold them directly.

## Workers

Two worker processes run the same loop, independently, with no leader and no shared memory.
PostgreSQL holds all their state.

1. **Expiry.** Read up to 50 due holds (`status = 'active' AND expires_at <= now()`) with no
   lock, in random order. Expire each with `expireHold`, in its own transaction: lock its
   sections in order, then `endHold` rechecks the status and the clock. The two workers may
   pick the same hold; the second finds it ended and does nothing. No hold row is ever locked
   before the section locks, so the lock order is the same as everywhere else.
2. **Allocation.** Read the sections that have `releasing` seats, in random order. For each,
   run passes until it has none, up to 10 offers per section per loop so one busy section
   cannot starve the others. The section lock is the pass's first lock and is taken with
   `SKIP LOCKED`: if another worker, or an API request, holds it, this worker moves on and
   the section is tried again at the next loop. Nothing is held while skipping, so this cannot
   invert the lock order, and it never treats an entry as ineligible.
3. **Idempotency cleanup**, once a minute (`WORKER_CLEANUP_INTERVAL_MS`): delete up to 500 keys
   older than 24 hours by the PostgreSQL clock at a time, at most 10 batches. Key rows are the
   first lock in the API's order and the cleanup takes no other lock. Against a request reusing
   the same key:
   - The request reclaims the row first: it holds the row lock until it commits, and the cleanup
     skips locked rows (`FOR UPDATE SKIP LOCKED`). A request that queued for the row before it
     aged holds the tuple lock while it waits, so the cleanup cannot slip in between.
   - The request committed first: `created_at` is now recent. `FOR UPDATE` re-reads the row
     and the delete checks the age again, so the stale selection deletes nothing.
   - The cleanup deletes first: the request's `INSERT … ON CONFLICT` waits for that delete,
     then inserts a new key. The request is handled as new, which is right for a key past 24 hours.
4. Write the heartbeat file, then sleep 250 ms, or not at all when a batch limit was reached.

**Exactly once.** A piece of work may be *attempted* more than once (two workers, a retry after
a crash). Its *effect* happens once, because every effect is a conditional transition checked
under the section lock and backed by constraints: `endHold` changes only an active hold on the
right side of its deadline, an entry leaves `waiting` once (`keep_final_status`), an entry
has at most one offer (`holds_one_offer_per_entry`), a seat at most one open claim.

**Crashes.** Each unit of work is one transaction. A worker that dies before commit leaves
nothing: PostgreSQL rolls back when the connection drops, the locks go with it, and the
`releasing` seats or due hold are still there for the next loop of either worker. A worker that
dies after a commit has finished that unit; the next pass starts from the committed state. No
repair is ever needed.

**Retries.** A transaction that loses a lock wait is retried up to 3 times (see below); after
that the unit is logged and left for the next loop. Errors are caught per unit, so one failing
hold or section does not stop the others.

**Logs.** Workers log one JSON object per line (Nest's JSON format); the `message` field holds
an `event` name, the `instance`, and ids, counts and error codes only: never user ids, request
bodies, or PostgreSQL's `detail`, which can contain values. Events: `worker_started`,
`worker_backlog` (overdue holds and sections with `releasing` seats found at startup, which is
what a crash or a stop leaves behind), `holds_expired`, `offer_created`,
`seats_released_to_sale`, `allocation_restarted` (an overdue hold ended first),
`idempotency_keys_deleted`, `worker_stopping`, `worker_stopped`, and `*_failed` errors with
`willRetry`. Transaction retries are logged by the shared transaction runner as text inside the
JSON line. The API keeps its text log format.

**Shutdown.** SIGTERM stops the loop after the current unit of work, logs `Stopped` and closes
the connections; Docker allows 15 seconds before SIGKILL. The exit code is then 143, because Nest
re-raises the signal after its shutdown hooks; 137 would mean the grace period ran out. Pending
work is never lost by a stop: it is rows, and the next worker to start finds them.

**Fault injection (tests only).** `WORKER_FAULT_POINT` names one point at which the worker logs
`Fault point reached` and then waits forever, transaction open, for the test to kill it. The
points are `expiry-after-first-write`, `allocation-before-first-write`,
`allocation-after-first-write` and `allocation-after-commit`. Only the `worker-fault` service sets
it, and that service is behind the `fault-injection` Compose profile, so `docker compose up`
never starts it. Unset, the checks do nothing. The same service also runs, with a short
`WORKER_CLEANUP_INTERVAL_MS` and no fault point, as the isolated cleaner in the cleanup tests.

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
- A disconnected Redis fails a command at once; a connected Redis that does not answer fails it
  after 1 second. The timeout covers the API's own event loop as well: under a burst the loop
  stalled for up to 136 ms, and the earlier 250 ms dropped replies Redis had already sent. If
  Redis does not answer, the limit cannot be checked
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

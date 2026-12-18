# Design

## How double booking is prevented

PostgreSQL decides who owns a seat, in two layers.

**Coordination.** Every transaction that changes seats, holds or the waitlist first locks the
rows of the sections it touches (`SELECT … FROM sections … ORDER BY code FOR NO KEY UPDATE`).
The order is always alphabetical, so two transactions cannot wait on each other. Inside the
locks, a hold reads the seats, refuses if any is taken, and claims them all, so a multi-seat
hold is all or nothing. A user's two simultaneous hold requests for different sections are
settled by a unique index on active holds: the second insert waits, then inserts nothing. The
full strategy is in [docs/architecture/coordination.md](docs/architecture/coordination.md).

**Enforcement.** Even if the code were wrong, the schema refuses a double booking. A partial
unique index allows one open claim per seat; deferred constraints require that a held or booked
seat points at a hold that claims it, that seat and hold statuses agree, and that a confirmed
hold has exactly one booking. A check constraint refuses a confirm or cancel *recorded* at or
after `expires_at`, and an expiry recorded before it. Some rules are the application's alone:
that the recorded time is the real clock, and that a hold has at least one seat. A direct
writer could break those; the split is listed in the coordination document.

**Time.** The database clock decides. It is read with `clock_timestamp()` in its own statement
after the locks are held, because a transaction that waited for a lock would otherwise use a
stale time (measured: 814 ms stale after an 800 ms wait). The same value is compared with
`expires_at` and stored as `ended_at`, so the decision and the constraint always agree.

**Why this approach.** Locking per section keeps it simple to reason about: one rule for every
writer, one lock order, no retries for business reasons. Sections are independent, so holds in
different sections run in parallel. Test T1 (200 users, one seat, two API instances) gives
exactly one 201 and 199 409s, and a deliberately removed section lock makes it fail, with
500 errors from the unique index.

## Workers and the waitlist

Two identical workers poll PostgreSQL every 250 ms. There is no queue: the pending work *is* the
data. An overdue hold is a row with `status = 'active'` past `expires_at`; a release waiting for
the waitlist is a section with `releasing` seats. Each unit of work is one transaction under the
same section locks as the API, and every change is conditional (an active hold, a waiting entry,
a releasing seat), so two workers, or a worker restarted after a crash, can attempt the same work
but its effect happens once. A crash before commit is rolled back by PostgreSQL; T3 kills a real
worker inside that window and checks that the restarted workers make exactly one offer.

When a section with waiting entries releases seats, its free seats are reserved too, as
`releasing`. The first fitting entry may need seats that were already free, and reserving them at
release time is what stops an ordinary hold taking them before a worker runs. A pass that finds
no fitting entry frees them again, so nothing stays blocked.

## What breaks first at 50,000 seats and 200,000 people

*Reasoning only; the load test in phase 6 will measure the current limits.*

1. **The section lock.** Every hold in a section queues on one row. With five sections and
   200,000 people, that is 40,000 people per lock. Each transaction is short (a few ms), but
   the queue still grows faster than it drains, requests reach the 2-second lock timeout, and
   retries add load. *Fix:* lock smaller units, such as rows or blocks of seats, with the same
   ordering rule; or put a virtual queue in front that admits people at the rate the database
   can serve.
2. **Database connections.** Each API instance has a pool of 20; waiting requests hold their
   connection while they wait for a lock. *Fix:* PgBouncer in transaction mode, more API
   instances, and failing fast when the pool is exhausted instead of queueing.
3. **The seat map.** `GET /seats` returns every seat. 200,000 people refreshing 50,000 seats is
   far more read traffic than writes. *Fix:* serve it from a cache or read replica updated a
   few times per second, and push changes over server-sent events; holds still go to the primary.
4. **nginx and one Redis.** nginx is a single instance; Redis is a single node for the rate
   limit. *Fix:* a managed load balancer, and Redis with a replica and failover. Failing closed
   on Redis is right for fairness but turns a Redis outage into a sales outage.

## What to monitor and alert on

- **Correctness:** the consistency audit used by the tests (no seat with two open claims, no
  confirmed hold without exactly one booking), run every minute. Any result is a page.
- **Contention:** lock wait time, lock timeouts and transaction retries per minute; deadlocks
  (should be zero).
- **Latency and errors:** p50 and p99 per endpoint; the rate of 409, 429, 503 and 5xx.
- **Workers:** age of the oldest overdue hold and of the oldest unserved release; heartbeat age.
- **Capacity:** database connections in use, Redis latency and availability.

## Considered and rejected

**A distributed lock in Redis per seat.** It looks fast, but Redis is not rolled back with
PostgreSQL: a crash or timeout between taking the Redis lock and committing leaves the two
disagreeing, and a lock that expires while its holder is paused lets two writers in. The database
would still need its own guarantees, so Redis would add a second source of truth without removing
the first.

**A job queue for the workers** (BullMQ on Redis). A job would be a second record of work the
database already records, and could be lost or duplicated relative to it. Polling indexed rows
costs a few cheap queries a second.

**One lock for the whole event.** Simpler still, but every hold in the venue would queue on one
row. Section locks keep the same reasoning with five independent queues.

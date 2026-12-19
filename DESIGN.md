# Design

## How double booking is prevented

PostgreSQL decides who owns a seat, in two layers.

**Coordination.** Every transaction that changes seats, holds or the waitlist first locks the
rows of the sections it touches (`SELECT … FROM sections … ORDER BY code FOR NO KEY UPDATE`).
The order is always alphabetical, so two transactions cannot wait on each other. Inside the
locks, a hold reads the seats, refuses if any is taken, and claims them all, so a multi-seat
hold is all or nothing. A unique index on active holds settles one user's simultaneous holds in
different sections. Details: [docs/architecture/coordination.md](docs/architecture/coordination.md).

**Enforcement.** Even if the code were wrong, the schema refuses a double booking. A partial
unique index allows one open claim per seat; deferred constraints require that a held or booked
seat points at a hold that claims it, that seat and hold statuses agree, and that a confirmed
hold has exactly one booking. A check constraint refuses a confirm or cancel *recorded* at or
after `expires_at`, and an expiry recorded before it. A few rules are the API's alone
(listed in coordination.md).

**Time.** The database clock decides. It is read with `clock_timestamp()` in its own statement
after the locks are held, because a transaction that waited for a lock would otherwise use a
stale time (measured: 814 ms stale after an 800 ms wait). The same value is compared with
`expires_at` and stored as `ended_at`, so the decision and the constraint always agree.

**Why this approach.** Locking per section keeps it simple to reason about: one rule for every
writer, one lock order, no retries for business reasons, and sections run in parallel. Test T1
(200 users, one seat, two API instances) gives exactly one 201, and fails without the lock.

## Workers and the waitlist

Two identical workers poll PostgreSQL every 250 ms. There is no queue: the pending work *is* the
data (overdue active holds, `releasing` seats). Each unit of work is one transaction under the
API's section locks, and every change is conditional, so two workers, or a worker restarted after
a crash, may attempt the same work but its effect happens once. PostgreSQL rolls back a crash
before commit; T3 kills a real worker there and finds exactly one offer after the restart.

A release in a section with waiting entries reserves its free seats too, since the first fitting
entry may need them; a pass that serves nobody frees them.

## What breaks first at 50,000 seats and 200,000 people

The [local load test](README.md#load-test) used 500 seats and 1,000 users. The following
are projections for a larger event.

1. **The section lock.** Every hold in a section queues on one row: 40,000 people per lock.
   Transactions are short, but the queue outgrows them, requests reach the 2-second lock
   timeout, and retries add load. *Fix:* lock smaller units (blocks of seats) in the same order,
   or a virtual queue that admits people at the rate the database can serve.
2. **Database connections.** Each API instance has a pool of 20; waiting requests hold their
   connection while they wait for a lock. Locally this already broke: the final audit saw HTTP 500
   pool timeouts at 1,000 users. Requests certain to fail are now rejected before locking, fewer
   statements run under the locks, and a pool timeout is a retryable 503. *Fix at scale:*
   PgBouncer in transaction mode and an admission queue ahead of the pool.
3. **The seat map.** The page polls `GET /seats` (every seat) and `GET /me` once a second, so
   200,000 open pages send 400,000 requests a second, nearly all with unchanged answers.
   *Fix:* a cache or read replica refreshed a few times a second, with changes pushed over
   server-sent events.
4. **nginx and one Redis.** nginx is a single instance; Redis is a single node for the rate
   limit. *Fix:* a managed load balancer, and Redis with a replica and failover. Failing closed
   on Redis is right for fairness but turns a Redis outage into a sales outage.

## What to monitor and alert on

- **Correctness:** the consistency audit used by the tests (no seat with two open claims, no
  confirmed hold without exactly one booking), run every minute. Any result is a page.
- **Contention:** lock wait time, lock timeouts and transaction retries per minute; deadlocks
  (should be zero).
- **Latency and errors:** p50 and p99 per endpoint; the rate of 409, 429, 503 and 5xx.
- **Workers:** age of the oldest overdue hold and oldest unserved release; heartbeats.
- **Capacity:** database connections in use, Redis latency and availability.

## Considered and rejected

**A distributed lock in Redis per seat.** Redis is not rolled back with PostgreSQL, so a crash
between the two leaves them disagreeing, and a lock that expires while its holder is paused lets
two writers in. The database would still need its own guarantees.

**A job queue for the workers** (BullMQ on Redis): a second record of work the database already
records, which could be lost or duplicated relative to it. Polling costs a few cheap queries a
second.

**One lock for the whole event.** Simpler, but the whole venue would queue on one row.

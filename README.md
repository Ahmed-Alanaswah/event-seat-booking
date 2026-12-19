# Event Seat Booking Service

Sells 500 seats for one event, to many people at once, without ever selling a seat twice.
People hold seats for 10 minutes, then confirm them or lose them. Released seats go to a
waitlist before they go back on sale.

> **Status:** Phase 8 (final corrections) complete, pending the owner's review. 254 tests pass,
> including T1–T5, and the unchanged 1,000-user load run passed 11 consecutive times at
> `9f39323` (main stack and a fresh clone) with zero unexpected errors and zero double bookings. See
> [Load test results](#load-test-results).


## Run it

You need Docker. From a fresh clone:

    docker compose up

| What | Where |
|------|-------|
| Web page | http://localhost:3000 |
| API, through nginx | http://localhost:8080 (try `/health`) |
| API instances directly, for tests | http://localhost:8081 and http://localhost:8082 |
| PostgreSQL and Redis, for tests | `localhost:55432` and `localhost:56379` |

Migrations and the seed run by themselves, once, before the API and workers start. Running them
again changes nothing. `docker compose down` stops everything; adding `-v` also deletes the data.

## Test it

You need Node.js 24 or newer, and the stack running.

    npm ci
    npm test

`npm test` runs the unit tests (shared code, and the web page's logic and translations), then
the integration tests against the real PostgreSQL, Redis and containers. `npm run lint`,
`npm run typecheck` and `npm run build` check the code.

The integration tests include the required T1, T4 and T5 (`tests/integration/mandatory.test.ts`),
T2 (`workers.test.ts`) and T3 (`crash-recovery.test.ts`). Some files change the stack on
purpose and always restore it: `resilience.test.ts` kills `api-1` and stops Redis;
`workers.test.ts`, `waitlist.test.ts`, `crash-recovery.test.ts` and
`idempotency-cleanup.test.ts` stop and restart the workers. The last two start one more real
worker from a test-only Compose profile: one that stops at a fault point and is then killed with
SIGKILL, or one that cleans up keys every 200 ms (see "Fault injection" in
[coordination.md](docs/architecture/coordination.md)).

Each test file creates its own event and random user ids, so the demo event is left alone.
When a file passes its consistency audit, it deletes its events and its users' idempotency
keys, and nothing else; it refuses to delete the demo event or any event it did not create. A
file that fails its audit leaves its data for inspection.

## Load test

With Docker Compose running, use Node.js 24 or newer.

```sh
npm ci
npm run load
```

The command checks PostgreSQL and Redis through nginx and checks both workers' heartbeats.
Each run creates a fresh 500-seat event. It launches 1,000 distinct users in ten waves, 100 ms
apart. Each user picks 1–4 distinct seats at random from the opening availability snapshot,
sends one hold request through nginx and immediately confirms any successful hold. Users can
pick the same seats across waves, so `409 SEAT_UNAVAILABLE` is expected even if seats remain
free. The run exercises holds and confirmations while both workers are active. T2 and T3
exercise worker expiry and waitlist recovery.

The report counts workload requests and latency from the client through receipt of the response
body. Its p95 includes successful and failed holds and confirmations. Total execution time
includes setup, PostgreSQL verification and cleanup. PostgreSQL supplies the booked-seat count
and the count of seat IDs claimed by multiple bookings. The script checks the broader database
invariants and reconciles successful API confirmations with persisted bookings and seats.
Successful runs clean up their event and test keys. A failed check exits nonzero and retains the
event for inspection.

The benchmark measures an opening rush against one local stack and one 500-seat event.
Continuous browser polling and sustained sales traffic are outside this workload.

### Load test results

**Phase 6 run (18 December 2026, HEAD `8023b3e`).** 1,000 users within 924 ms, 385 booked seats,
zero double bookings, p95 2.334 s, total 4.902 s, 800 expected `SEAT_UNAVAILABLE` conflicts.

**The final audit failed it (NO-GO).** Two independent runs at `8023b3e` answered 94 and 333
requests with HTTP 500 (p95 7.2 s and 8.1 s, totals 12.1 s and 15.1 s). Still zero double
bookings. I reproduced it at the start of Phase 8: 11 HTTP 500s, p95 6.9 s (two more baseline
runs passed with p95 5.4 s and 6.4 s, so it was intermittent).

**Root cause.** Every 500 was a `pg-pool` connection-checkout timeout (5 s). Sampling
`pg_stat_activity` during a run showed 32 of 40 API connections waiting in PostgreSQL's lock
queue while about 2.5 did work: a hold for seats in several sections holds the first section
locks while it waits for the others, so locked transactions ran nearly one at a time, each taking
7–8 client round trips. Requests queued behind them missed the checkout deadline. A pool of 6
instead of 20 drained at the same rate, so the pool was not the limit.

**Correction** (details in [coordination.md](docs/architecture/coordination.md)):

1. A hold request whose answer is already certain (an active hold, or a requested seat that is
   not free) is rejected before any section lock is taken. Everything else is decided under the
   locks as before.
2. Fewer statements are sent while the locks are held: hold creation 8 round trips to 5, confirm
   7 to 5.
3. A pool checkout or connect timeout is answered `503 SERVICE_UNAVAILABLE` with
   `Retry-After: 2`, not 500.
4. The rate limiter's Redis command timeout went from 250 ms to 1 s. The fresh-clone check found
   3 limiter 503s while Redis answered in 64 µs: the timeout includes the API's own event-loop
   stalls (measured up to 136 ms under the burst).

**Runs on the corrected build** (`npm run load`, workload unchanged, each on a fresh event; all
passed every check: zero unexpected errors, zero double bookings, both API instances, database
audit empty, bookings and seats reconciled with confirmations):

| Stack | Runs | Launch window | Booked seats | p95 | Total time |
|-------|-----:|---------------|--------------|-----|------------|
| Main stack, HEAD `9f39323` | 5 | 0.91–1.02 s | 376–392 | 1.12–1.46 s | 3.78–4.53 s |
| Fresh clone, no-cache build, HEAD `9f39323` | 5 | 0.95–1.41 s | 377–389 | 2.38–4.82 s | 5.38–9.33 s |
| Fresh clone, right after the full test suite | 1 | 1.54 s | 379 | 3.43 s | 7.76 s |
| Main stack, before the Redis fix (`1dfd059`) | 5 | 0.94–0.99 s | 371–396 | 1.18–1.76 s | 3.94–4.63 s |

Failed runs during Phase 8, kept for the record: the baseline above (11 HTTP 500s), and one
fresh-clone run at `1dfd059` with 3 `SERVICE_UNAVAILABLE` from the rate limiter, which led to
fix 4.

Typical output (main stack, run 1 at `9f39323`): 1,000 users in 914 ms, 1,204 requests, 204
holds and 204 confirmations, 390 booked seats, 0 double bookings, 796 `SEAT_UNAVAILABLE`,
p95 1,455 ms, workload 2,862 ms, total 4,528 ms, api-1 602 and api-2 602 requests.

## How it fits together

```text
browser ──► web (Next.js) :3000
   └──────► nginx :8080 ──► api-1, api-2 (NestJS) ──► PostgreSQL, Redis
                            worker-1, worker-2 ─────► PostgreSQL
```

| Directory | Purpose |
|-----------|---------|
| `apps/server` | NestJS code for the API, the workers and the migration job: one codebase, three entry points |
| `apps/server/migrations` | The database schema, in SQL |
| `apps/web` | The page, in English and Arabic |
| `packages/contracts` | Request and response types, validation and error codes shared by server and web |
| `tests` | Unit and integration tests |
| `infra/nginx` | Load balancer configuration |
| `docs/architecture` | [How concurrent operations are coordinated](docs/architecture/coordination.md) and [how the page works](docs/architecture/frontend.md) |
| `docs/ai-sessions` | AI session index and findings |

Dependencies point one way, and lint rules check it: modules use `platform`, `platform` never
uses modules, and the web app reaches the server only through the API and the contracts.

PostgreSQL decides who owns a seat. Redis only counts requests for the rate limit. The workers
keep no state of their own: their pending work is rows in PostgreSQL, so either can stop, crash
or restart at any time.

## API

Every request needs an `X-User-Id` header, except `/health`. Errors look like
`{"error": {"code": "SEAT_UNAVAILABLE", "message": "…", "unavailable": ["A-1-1"]}}`.

| Request | Success | Notes |
|---------|---------|-------|
| `GET /events/:eventId` | 200 | Name, start time, time zone and sections |
| `GET /events/:eventId/seats` | 200 | All 500 seats: `free`, `held`, `booked`, or `mine` for your own active hold |
| `POST /events/:eventId/holds` `{"seatIds": [...]}` | 201 | 1 to 6 seats, all or none. Rate-limited; optional `Idempotency-Key` |
| `POST /holds/:holdId/confirm` | 200 | Optional `Idempotency-Key` |
| `DELETE /holds/:holdId` | 204 | |
| `POST /events/:eventId/waitlist` `{"section": "A", "count": 2}` | 201 | 1 to 6 seats. Returns the entry and its position; 409 `ALREADY_ON_WAITLIST` if you already wait in that section |
| `DELETE /waitlist/:entryId` | 204 | Only a `waiting` entry; an offered or cancelled one is 409 `WAITLIST_ENTRY_NOT_WAITING` |
| `GET /me?eventId=` | 200 | Your active hold, bookings and waitlist entries, and the server time. `eventId` defaults to the demo event |
| `GET /health` | 200 | `ok` or `degraded`, per connection |

Someone else's hold answers 404 `HOLD_NOT_FOUND`, and someone else's waitlist entry 404
`WAITLIST_ENTRY_NOT_FOUND`, so ids reveal nothing.

A waitlist offer is an ordinary 10-minute hold, marked `fromWaitlist` in `GET /me`; confirm or
cancel it like any other. An offer that runs out passes its seats on to the next entry; the
entry it was made for stays `offered` and is not served again.

## The web page

Open http://localhost:3000, enter a name, and pick up to six seats. The name is kept in
localStorage and sent as `X-User-Id`; each name has its own holds, waitlist entries and
bookings, and the header switches between names. `?event=<id>` opens another event, such as a
test event.

- **Live updates by polling:** seats and `GET /me` once a second per visible tab, so changes
  show within about a second (measured 0.24 to 0.74 s). Polling needs nothing more from the
  server and passes through nginx to both instances unchanged; its cost grows with the number
  of open pages, which DESIGN.md addresses for a large sale.
- **Countdown** by the database clock: `GET /me` returns `serverTime`, and the page keeps its
  offset from the browser's clock.
- **Every API error code** has a message in both languages, and 429 and 503 count down their
  `Retry-After`. A hold or confirm that gets no answer is retried with the same
  `Idempotency-Key`, so it cannot take effect twice.
- **Waitlist offers** appear as a banner and in the booking panel with their own countdown.
- Light and dark themes, phones to wide screens, keyboard access to every seat, reduced motion.

Details, and what was checked in the browser: [docs/architecture/frontend.md](docs/architecture/frontend.md).

### Screenshots

Captured in Chrome with an isolated preview event and sample bookings.

![Desktop seat map with two seats selected](docs/screenshots/desktop.png)

<details>
<summary>Mobile hold and confirmation</summary>

![Mobile seat map with an active hold countdown and confirmation button](docs/screenshots/mobile.png)

</details>

<details>
<summary>Arabic right-to-left layout</summary>

![Arabic booking page with mirrored seat order and left-to-right seat IDs](docs/screenshots/arabic-rtl.png)

</details>

<details>
<summary>Dark mode</summary>

![Dark-mode seat map with selected, held and booked seats](docs/screenshots/dark-mode.png)

</details>

## Assumptions

- **Rate limit and idempotency.** The two rules conflict when a repeated request arrives over
  the limit. Every hold request counts, repeats included, but an exact repeat always gets its
  original response, because it changes nothing.
- **429 responses are not stored** under an idempotency key. The request was never accepted, and
  replaying the 429 for 24 hours would make its `Retry-After` wrong.
- **Waitlist and active holds.** A waiting user who already has an active hold is skipped, keeps
  their place, and is considered again at the next release in that section.
- **Released seats** (a hold cancelled or expired) become free at once, unless someone is
  waiting in that section. Then they, and every other free seat of the section, are reserved for
  the waitlist and show as "held" until a worker has served it, normally within a second. An
  entry may need released and already-free seats together, so reserving only the released ones
  would let an ordinary hold take the rest first.
- **Waitlist order.** The earliest entry that fits gets the seats. An earlier entry that wants
  more seats than were released keeps its place. Seats next to each other in one row are
  preferred; if no row has enough, the offer uses the first seats by row and number. Joining
  does not trigger an offer: while seats are plainly free, you can hold them directly.
- **`X-User-Id` is UTF-8**, so names can be in Arabic. Plain ASCII ids work as usual. The id is
  exactly the decoded text: only the spaces and tabs that HTTP itself strips are removed, and
  there is no Unicode normalization, so "é" typed as one code point and as "e" plus an accent are
  two users, in the browser and in curl alike. Other whitespace at either end, control
  characters and malformed UTF-8 are refused with 400. The limit of 50 counts code points, not
  bytes.
- **What the rate limit counts.** Every hold request from a valid `X-User-Id`, including ones
  with malformed JSON, a malformed event id or a malformed `Idempotency-Key`. Over the limit
  these get 429 like any other. A request without a valid `X-User-Id` cannot be counted against
  anyone and gets 400. Details in [coordination.md](docs/architecture/coordination.md).
- **Confirm bodies.** Confirm needs no body. Under an idempotency key, a body is compared like
  any other: no body, an empty body and `{}` are the same request, anything else under the same
  key gets 422.
- **`/health` always answers 200** and reports each connection in the body. It does not need
  `X-User-Id`.
- **Redis down.** The rate limit cannot be checked, so new hold requests get 503. An exact repeat of
  a stored request is still replayed. Confirm, cancel and reads do not use Redis.
- **Business errors are stored** under an idempotency key, like successes: a repeat of a request
  that got 409 gets the same 409, even if the seat has been freed since. Use a new key for a new
  attempt.
- **A hold past its deadline** cannot be confirmed (409 `HOLD_EXPIRED`) or cancelled (409
  `HOLD_NOT_ACTIVE`), even before a worker has expired it.
- **The seat map in Arabic mirrors with the page.** The brief says the whole layout reads right
  to left and does not say which side of a row seat 1 is on, so in Arabic seat 1 and section A
  start on the right. Seat ids themselves stay left to right.
- **No name, no data.** Every API request needs `X-User-Id`, the event details included, so the
  page asks for a name before it shows the event.
- **Extra error codes** cover cases the assignment leaves open: `NOT_FOUND`, `EVENT_NOT_FOUND`,
  `WAITLIST_ENTRY_NOT_FOUND`, `WAITLIST_ENTRY_NOT_WAITING`, `SERVICE_UNAVAILABLE` and
  `INTERNAL_ERROR`.

## Known limitations

- **Expiry is not instant.** A worker expires an overdue hold within about a second of its
  deadline (250 ms polling). Until then its seats show as "held", but it can no longer be
  confirmed or cancelled. With both workers stopped, nothing expires, though a user who holds
  seats again still has their own overdue hold expired at once.
- **nginx can take up to about 12 seconds** to send traffic to a restarted API instance again. Its
  DNS cache is short (2 s) but not zero; until it refreshes, every request goes to the other one.
- **A burst queues for database connections.** Hold writes are bounded by the section locks,
  not by connections. A request that waits more than 5 seconds for a pooled connection gets 503
  `SERVICE_UNAVAILABLE` with `Retry-After: 2`, and nothing is written. The 1,000-user burst
  drains in 2–7 seconds on this machine; a slower machine has less margin.
- **Redis that stops answering costs a hold request up to 1 second** before it fails closed with
  503. A disconnected Redis fails at once.
- **Retried transactions.** A statement waits at most 2 seconds for a lock
  (`DATABASE_LOCK_TIMEOUT_MS`); the transaction is then retried, up to 3 times in all. If all
  three fail, the answer is 503 `SERVICE_UNAVAILABLE` with `Retry-After: 2`, after about 6
  seconds, and nothing has been written.
- **The schema does not check everything.** It refuses double bookings and inconsistent states,
  but trusts the API for some rules, such as recorded times being the database clock and a hold
  having at least one seat. See "Enforced by the application only" in
  [coordination.md](docs/architecture/coordination.md).
- **Idempotency keys** are deleted by the workers about a minute after they turn 24 hours old, up
  to 5,000 per minute per worker. A key reused after 24 hours is taken over even if it has not
  been deleted yet.
- **A release in a section with waiting entries reserves the whole section** until a worker pass
  has run, normally within a second. Ordinary holds there are refused meanwhile. Under constant
  churn (holds ending every few hundred milliseconds in a section with waiting entries that do
  not fit) the section is reserved for a good part of the time; it is never blocked for good,
  because each pass that serves nobody frees it. The concurrent test in `waitlist.test.ts` sees
  whole rounds of ordinary holds refused this way.
- **Worker logs are JSON, API logs are text.** Each worker event is one JSON line with an event
  name, ids and counts, never user ids or request bodies; the API kept its text format. Events are
  listed under "Workers" in [coordination.md](docs/architecture/coordination.md).
- **Waitlist offers are made one per transaction.** A release that serves many entries takes one
  short pass per entry, up to 10 per section per loop of each worker.

- **Polling costs one seats request and one `/me` request per second per open page.** Fine for
  this venue; for a large sale, see "What breaks first" in DESIGN.md.
- **The page does not show who holds a seat**, only that it is held: the API does not say, by
  design.
- **A hold or offer cancelled in its last second is reported as expired** on the page: when a hold
  disappears from `/me`, the page tells the two apart by the deadline.

## Next steps

- **Find why fresh databases are slower.** On a freshly built stack p95 rose from 2.4 s to 4.8 s
  over five runs, against 1.1–1.5 s on the long-running stack. The fresh database showed tens of
  thousands of sequential scans on `hold_seats`, `holds` and `sections`; its statistics come
  from nearly empty tables. Not yet diagnosed. It narrows the margin to the 5-second checkout
  limit.
- **Lock smaller units than sections**, or admit buyers through a queue, before a larger sale:
  see DESIGN.md.
- **Look into one unexplained test failure.** `idempotency-cleanup.test.ts` ("at most 5,000 keys
  per run") failed once on the fresh-clone stack: one cleanup run deleted 5,600 keys. It passed
  in every other run, including three reruns on that stack, and forced query plans did not
  reproduce it. The cause is unknown.
- Server-sent events instead of one-second polling, and metrics and alerts as listed in DESIGN.md.

## Where the AI was wrong

Recorded as it happens, with evidence, in
[docs/ai-sessions/AI_FINDINGS.md](docs/ai-sessions/AI_FINDINGS.md). Phase 8 examples:

- The pool-saturation fix was first measured only on the long-running stack. The required
  fresh-clone check then found limiter 503s that the main stack never showed.
- Twice the AI committed while a check was failing (a typecheck, then lint), because it chained
  the commit after a piped or `;`-separated check. Both were fixed in follow-up commits.
- A regression test for the Redis timeout first passed with the old, broken value. It blocked the
  event loop in the wrong phase, so it proved nothing until it was rewritten and seen to fail.
- Earlier, the Codex session archiver missed each session's final records, which the final
  audit reported.

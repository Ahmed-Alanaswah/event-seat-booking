# Event Seat Booking Service

Sells 500 seats for one event, to many people at once, without ever selling a seat twice.
People hold seats for 10 minutes, then confirm them or lose them. Released seats go to a
waitlist before they go back on sale.

> **Status:** booking engine done (phase 3 of 8). The API holds, confirms and cancels seats, with
> the rate limit and idempotency keys; tests T1, T4 and T5 pass. Not built yet: the workers that
> expire holds and serve the waitlist (tests T2 and T3), the waitlist endpoints, and the
> interactive page.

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

`npm test` runs the unit tests, then the integration tests against the real PostgreSQL, Redis
and containers. `npm run lint`, `npm run typecheck` and `npm run build` check the code.

The integration tests include the required T1, T4 and T5 (`tests/integration/mandatory.test.ts`).
One file, `resilience.test.ts`, kills `api-1` and stops Redis on purpose, then waits for both to
come back. Each test file creates its own event, so the demo event is left alone.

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
| `docs/architecture` | [How concurrent operations are coordinated](docs/architecture/coordination.md) |
| `docs/ai-sessions` | AI session index and findings |

Dependencies point one way, and lint rules check it: modules use `platform`, `platform` never
uses modules, and the web app reaches the server only through the API and the contracts.

PostgreSQL decides who owns a seat. Redis only counts requests for the rate limit.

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
| `GET /me?eventId=` | 200 | Your active hold, bookings and waitlist entries, and the server time. `eventId` defaults to the demo event |
| `GET /health` | 200 | `ok` or `degraded`, per connection |

Someone else's hold answers 404 `HOLD_NOT_FOUND`, so hold ids reveal nothing.

## Assumptions

- **Rate limit and idempotency.** The two rules conflict when a repeated request arrives over
  the limit. Every hold request counts, repeats included, but an exact repeat always gets its
  original response, because it changes nothing.
- **429 responses are not stored** under an idempotency key. The request was never accepted, and
  replaying the 429 for 24 hours would make its `Retry-After` wrong.
- **Waitlist and active holds.** A waiting user who already has an active hold is skipped, keeps
  their place, and is considered again at the next release in that section.
- **Cancelled seats** become free at once, unless someone is waiting in that section. Then they
  stay reserved, and show as "held", until a worker has served the waitlist.
- **`X-User-Id` is UTF-8**, so names can be in Arabic. Plain ASCII ids work as usual. The limit of
  50 counts characters, not bytes.
- **`/health` always answers 200** and reports each connection in the body. It does not need
  `X-User-Id`.
- **Redis down.** The rate limit cannot be checked, so new hold requests get 503. An exact repeat of
  a stored request is still replayed. Confirm, cancel and reads do not use Redis.
- **Business errors are stored** under an idempotency key, like successes: a repeat of a request
  that got 409 gets the same 409, even if the seat has been freed since. Use a new key for a new
  attempt.
- **A hold past its deadline** cannot be confirmed (409 `HOLD_EXPIRED`) or cancelled (409
  `HOLD_NOT_ACTIVE`), even before a worker has expired it.
- **Extra error codes** cover cases the assignment leaves open: `NOT_FOUND`, `EVENT_NOT_FOUND`,
  `WAITLIST_ENTRY_NOT_FOUND`, `WAITLIST_ENTRY_NOT_WAITING`, `SERVICE_UNAVAILABLE` and
  `INTERNAL_ERROR`.

## Known limitations

- **Expired holds stay visible until a worker runs.** Phase 4 adds the workers. Until then, another
  user's hold past its deadline keeps its seats shown as "held". Your own is expired at once when
  you hold seats again.
- **nginx can take up to about 12 seconds** to send traffic to a restarted API instance again. Its
  DNS cache is short (2 s) but not zero; until it refreshes, every request goes to the other one.
- **Retried transactions.** A statement waits at most 2 seconds for a lock
  (`DATABASE_LOCK_TIMEOUT_MS`); the transaction is then retried, up to 3 times in all.

## Where the AI was wrong

Recorded as it happens in [docs/ai-sessions/AI_FINDINGS.md](docs/ai-sessions/AI_FINDINGS.md).

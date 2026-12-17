# Event Seat Booking Service

Sells 500 seats for one event, to many people at once, without ever selling a seat twice.
People hold seats for 10 minutes, then confirm them or lose them. Released seats go to a
waitlist before they go back on sale.

> **Status:** foundation only (phase 2 of 8). The stack, database schema, seed, health check and
> page layout work. Holding, confirming, the waitlist and the required tests T1 to T5 are not
> built yet.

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
- **Extra error codes** cover cases the assignment leaves open: `NOT_FOUND`, `EVENT_NOT_FOUND`,
  `WAITLIST_ENTRY_NOT_FOUND`, `WAITLIST_ENTRY_NOT_WAITING`, `SERVICE_UNAVAILABLE` and
  `INTERNAL_ERROR`.

## Where the AI was wrong

Recorded as it happens in [docs/ai-sessions/AI_FINDINGS.md](docs/ai-sessions/AI_FINDINGS.md).

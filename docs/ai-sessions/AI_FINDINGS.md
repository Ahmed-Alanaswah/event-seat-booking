# AI findings

Genuine mistakes made by AI tools on this project, how each was found, and how the correction
was checked. This feeds the README section "Where the AI was wrong". Add an entry only when the
mistake really happened.

Sessions: Claude Code `c31070a3-c7e3-4e42-b395-96581c605c72` for entries 1 to 5; the phase 3 audit
section names its own.

## Phase 1: architecture

### 1. Only some operations locked the section

- **Proposed:** waitlist allocation and joins lock the section. Creating, cancelling and
  expiring a hold lock only the hold and its seats.
- **Wrong because:** a seat released during an allocation pass could be missed, and someone could
  join the waitlist between a cancel's "is anyone waiting?" check and its commit.
- **Found by:** the repository owner, reviewing the proposal.
- **Impact:** possible waitlist bypass (R7). No code had been written.
- **Correction:** every writer locks all affected sections first, in order. See
  [coordination.md](../architecture/coordination.md).
- **Evidence:** partial. The locking behaviour the design relies on was checked against
  PostgreSQL 18: foreign-key checks do not wait on the section lock, holds in different
  sections do not block each other, and a second hold for the same user waits and is then
  refused. Regression tests for the races themselves belong to phases 3 and 4.

### 2. The rate-limit test was weakened to fit the design

- **Proposed:** in T4, count a request as "accepted" if it was not a 429, even if it got a 409.
- **Wrong because:** the assignment asks for exactly 10 accepted requests. Nine 409s are not that.
- **Found by:** the repository owner, reviewing the proposal.
- **Impact:** the test could have passed without showing ten successful holds.
- **Correction:** each hold is cancelled before the next request, so T4 must see ten 201s and five
  429s.
- **Evidence:** pending. T4 is written in phase 3.

### 3. Repeated requests were left out of the rate limit

- **Proposed:** replays of an idempotency key do not count towards the limit.
- **Wrong because:** R8 limits the requests a user sends, and a replay is one. The conflict with
  R9 was settled silently instead of being pointed out.
- **Found by:** the repository owner, reviewing the proposal.
- **Impact:** R8 would have been weakened without saying so.
- **Correction:** replays count. The conflict and the chosen order are documented in the README and
  in coordination.md.
- **Evidence:** pending. Implemented and tested in phase 3.

## Phase 2: foundation

### 4. nginx lost an API instance after a restart

- **Implemented:** an nginx upstream with plain `server api-1:3000` and `server api-2:3000` lines.
- **Wrong because:** nginx looks such names up once, at startup. Docker can give a restarted
  container a different address.
- **Found by:** stopping and restarting both API containers as a failure check. Afterwards 12 of
  12 requests went to `api-1`, and the nginx log showed it still calling an old address.
- **Impact:** one instance silently unused, and some requests failing with 503.
- **Correction:** Docker's DNS as `resolver`, with `resolve` on each server. The first version still
  recovered slowly, because nginx waits before retrying a failed lookup, so `resolver_timeout` was
  shortened too.
- **Evidence:** after two more restarts of both containers, both instances were serving again
  within 12 and 5 seconds, and 20 requests split 11 to 9.

### 5. Two seat colours were too faint

- **Proposed:** design tokens whose contrast was never measured.
- **Wrong because:** shapes need a contrast of at least 3:1. Booked seats in the dark theme had
  2.73:1, and gold seats on white had 2.01:1.
- **Found by:** calculating the contrast of every token pair.
- **Impact:** those seats would have been hard to see for some people.
- **Correction:** a lighter booked colour in the dark theme, and a darker outline for gold seats.
- **Evidence:** recalculated at 3.37:1 and 5.19:1.

## Phase 3: independent audit by Codex

Codex reviewed commit `bcda3a8` in session `01a28918-5d74-7fa3-b0c8-12b0933f20ed` and found the
defects below in code Claude Code wrote in phase 3. Claude Code corrected them in session
`0ad7b548-02a0-4273-97fb-0b805bf4f8c1`. "Reproduced" means the new regression test was run
against the `bcda3a8` server code (API images rebuilt from it), and failed as shown, before the
fix was restored and the same test passed.

Not a defect: DESIGN.md mentions a section lock removed on purpose to show that T1 then fails.
That was a deliberate test mutation, not an AI mistake. Codex reviewed it without repeating it.

### 6. Confirm ignored the body when matching an idempotency key (R9)

- **Wrong behaviour:** confirming one hold twice with the same key and the bodies
  `{"check":1}` and `{"check":2}` returned the same 200 both times. R9 requires 422.
- **Found by:** Codex, on both API instances.
- **Root cause:** the confirm controller did not read the body, and the service fingerprinted
  every confirm with `body: null`.
- **Correction:** the body is part of the fingerprint. No body, an empty body and `{}` remain
  one bodyless request, fingerprinted as `null` as before, so earlier keys still replay.
- **Regression tests:** `idempotency.test.ts`, "R9 for confirm": same body, different body,
  bodyless variants, 8 concurrent repeats across both instances, and two bodies racing under one
  key. Each checks that PostgreSQL has exactly one booking.
- **Reproduced:** 3 of the 4 tests failed on `bcda3a8` (`expected [ 200, undefined ] to deeply
  equal [ 422, 'IDEMPOTENCY_KEY_REUSED' ]`; in the race, both bodies "won"). The concurrent
  same-body test passed there too, as expected.
- **Verified:** all 4 pass after the fix.

### 7. Running out of transaction retries answered 500

- **Wrong behaviour:** a hold whose section stayed locked past all three attempts got
  `500 INTERNAL_ERROR` after about 6 seconds, for a transient condition.
- **Found by:** Codex, holding a section lock from another connection.
- **Root cause:** the transaction runner rethrew the last PostgreSQL error, which the error filter
  treats as unknown.
- **Correction:** the retry policy (`transient-retry.ts`) throws `TransactionContentionError`
  after the last transient failure; the filter answers 503 `SERVICE_UNAVAILABLE` with
  `Retry-After: 2` and a generic message, and logs the PostgreSQL code and message. Other
  errors are still thrown at once, without a retry.
- **Regression tests:** `idempotency.test.ts`, "runs out of lock time", for a hold and for a
  confirm: 503, the header, no database detail in the body, no hold, claim, booking or key row
  left, the log line, and success when the same key is used again. Unit tests in
  `transient-retry.test.ts` cover the three transient codes, the attempt limit, and four kinds
  of permanent error that must not be retried.
- **Reproduced:** both integration tests failed on `bcda3a8` with `[ 500, 'INTERNAL_ERROR' ]`
  after 6.1 seconds each.
- **Verified:** all pass after the fix.

### 8. Two different user ids could become one user

- **Wrong behaviour:** an id and the same id with a trailing no-break space reached the same
  hold. The browser client also normalized names to NFC, which direct clients did not, so
  canonically equivalent names were one user in the browser and two in curl.
- **Found by:** Codex, with live `/me` requests.
- **Root cause:** `parseUserId` used `String.prototype.trim()`, which removes all Unicode
  whitespace, not only what HTTP removes; `encodeUserIdHeader` applied `normalize('NFC')`.
- **Correction:** one policy for every client, in `packages/contracts/src/user-id.ts`: the id is
  exactly the decoded text; only spaces and tabs at the ends are removed, as HTTP does; no
  normalization; other whitespace at either end is refused with 400.
- **Regression tests:** `unit/user-id.test.ts` (raw-socket requests, ASCII, Arabic, Chinese and
  emoji names, composed and decomposed é, UTF-8 read as Latin-1, four kinds of Unicode
  whitespace, 50 code points of 4 bytes each, malformed input) and `holds.test.ts`, "X-User-Id
  identity policy", which checks ownership isolation through the API.
- **Reproduced:** the whitespace test failed on the `bcda3a8` server, which accepted the padded
  ids instead of answering 400. The NFC part was in the client code, visible at `bcda3a8`.
- **Verified:** all pass after the fix.

### 9. Some hold requests were not counted by the rate limit (R8)

- **Wrong behaviour:** hold requests with malformed JSON (400) or a malformed event id (404)
  created no Redis entry, so they never counted towards the limit and were never refused with 429.
- **Found by:** Codex (11 of each, zero entries). While writing the regression test, Claude Code
  found a third case Codex had not listed: a malformed `Idempotency-Key` (400) was not counted
  either.
- **Root cause:** body parsing, path validation and key validation all ran before the service
  asked the limiter.
- **Correction:** `admitBeforeParsing` asks the limiter in Express middleware, ahead of the body
  parser; the service validates the event id after admission; a refused request gets 429 (or 503)
  instead of any client error. R8/R9 precedence is unchanged. Requests without a valid
  `X-User-Id` still cannot be counted; this is documented in coordination.md.
- **Regression tests:** `idempotency.test.ts`, "R8 counts hold requests that fail before
  reaching the hold logic".
- **Reproduced:** failed on `bcda3a8`: `expected +0 to be 3` Redis entries.
- **Verified:** passes after the fix. A manual check also showed a 413 for an oversized body is
  counted.

### 10. The documentation overstated what the database enforces

- **Wrong claim:** DESIGN.md said the schema makes a confirm after the deadline "impossible".
- **Found by:** Codex, with rollback-only SQL probes; repeated by Claude Code on the same stack.
  PostgreSQL accepted an active hold with no claims, and a confirm 10 minutes after the deadline
  recorded with an `ended_at` one minute before it. The rollback left no rows.
- **Root cause:** the check constraint compares the recorded `ended_at`, which the writer
  supplies; only the API guarantees that it is the database clock.
- **Correction:** coordination.md, DESIGN.md and the README now separate rules the database
  enforces from rules only the application keeps. No schema change: the reasons are in
  coordination.md, "Enforced by the application only".
- **Verified:** documentation only; no test.

### 11. Weak test evidence

- **The lost-response test** could pass if the retry, not the original request, committed first:
  it checked the database only after retrying. It now waits until the original transaction has
  committed the hold and the stored response, then requires the retry to return that stored body
  and the same hold.
- **"Never limits confirm, cancel or reads"** made no read request. It now reads the event, the
  seat map and `/me` on both instances after the limit is reached.
- **Test data accumulated:** every run left its events behind (25 at the time of the audit). Test
  files now delete the events they created and their users' idempotency keys, after the
  consistency audit, and refuse to touch any other event. The 25 older test events were left in
  place. Found by Codex.
- **Verified:** the full run left the count of test events at 25, and the demonstration event
  unchanged (same checksum of all 500 seats).

## Phase 4: workers

Session: Claude Code `0ad7b548-02a0-4273-97fb-0b805bf4f8c1`.

### 12. A documented crash point was never reached

- **Wrong behaviour:** `allocation-after-commit` was listed in `FAULT_POINTS` and in
  coordination.md, but the allocator never called it, so a worker started with it ran normally.
  The crash after a commit, which the brief requires, could not be tested.
- **Found by:** the T3 test for that point, first run: "Timed out waiting for the fault worker to
  reach allocation-after-commit".
- **Root cause:** the AI wired the three points inside transactions and missed the one that
  belongs after `TransactionRunner.run` returns.
- **Correction:** `OfferAllocator.runPass` reaches `allocation-after-commit` after a committed
  offer, outside the transaction.
- **Verified:** `crash-recovery.test.ts`, "after a commit, before the rest of the work", passes:
  the worker stops with no open transaction and the section unlocked, the first offer survives
  the SIGKILL, and the restarted workers serve the second entry from the remaining seat.

### 13. Adapting two tests to the workers dropped assertions

- **Wrong behaviour:** two Phase 3 tests in `holds.test.ts` assumed no worker would expire a hold.
  To make them pass with workers running, the AI rewrote them and lost two assertions: that another
  user's hold on the seats of an overdue, unprocessed hold gets `SEAT_UNAVAILABLE`, and that a
  confirm refused after a lock wait leaves the hold `active` (it does not end the hold itself).
  The tests still passed, so nothing flagged it.
- **Found by:** the AI, comparing the file with `de24dc1` after the brief said not to weaken
  any assertion.
- **Root cause:** the AI changed what the tests checked to fit the new environment, instead of
  changing the environment the tests run in.
- **Correction:** both tests run their original assertions, unchanged, with the normal workers
  stopped (`withWorkersStopped`), then start them and check that a worker expires the hold.
- **Verified:** `git diff -w de24dc1` of the file removes no line; it has 77 `expect(` calls
  instead of 75; both tests pass in the full run.

## Phase 5: web page

Session: Claude Code `6692a407-817f-454e-8620-5e5b63419fe3`.

### 14. The page judged a hold's outcome from its first snapshot

- **Wrong behaviour:** to say what happened when a hold disappears (confirmed, expired or
  cancelled), the page compared the time with the deadline of the hold as it was first seen, and
  kept that snapshot until the hold id changed. A waitlist offer that a worker had expired was
  reported as "Offer declined".
- **Found by:** the browser check of automatic expiry. To avoid waiting 10 minutes, the test
  moved the offer's deadline in the isolated test event; `/me` and the countdown showed the new
  deadline, the outcome logic still used the old one. PostgreSQL showed the hold `expired`.
- **Impact:** a hold's deadline does not change in normal use, so users would not have seen it,
  but the logic depended on data it had stopped reading.
- **Correction:** the workspace keeps the latest snapshot of the hold and decides when its id
  changes (`booking-workspace.tsx`); the decision itself is a pure function (`hold-outcome.ts`).
- **Verified:** repeated in the browser with an ordinary hold: "Your hold expired", the seat back
  to Available. `test/hold-outcome.test.ts` covers held, offered, confirmed, expired and
  cancelled, for holds and offers.

### 15. The first page design broke an existing test's guarantee

- **Wrong behaviour:** the page waits for the saved name, which only the browser can read, so the
  AI's first version rendered an empty skeleton on the server. The page then no longer served its
  translated content in the HTML, which `foundation.test.ts` ("serves the web page in ar, laid
  out rtl") checks with the heading "خريطة المقاعد".
- **Found by:** the AI, reading the existing tests for port 3000 before running the full suite.
- **Correction:** the server now renders the real frame of the page with placeholder seats: the
  translated headings, the stage and the legend. The test was not changed.
- **Verified:** `curl` with `locale=ar` and `locale=en` cookies returns `dir="rtl"` with
  "خريطة المقاعد" and `dir="ltr"` with "Seat map"; the full suite result is under "Phase 5 checks"
  below.

## Phase 6: integration and load testing

Session: Codex `01a289ae-7030-7a63-8af7-eafc65fa7b30`.

### 16. The resilience test released the stack while one API was still reconnecting

- **Evidence.** In the first full-suite run, T1 returned one 201, 99 seat conflicts and 100
  unexpected 503 responses. Both T4 cases also received alternating 503 responses.
  The `api-1` logs showed that its Redis client was still unable to send commands.
- **Cause.** The test waited for one hold to succeed after Redis restarted, then checked only
  that nginx reached both instances. `/health` can respond with an instance ID while Redis is
  still down for that instance.
- **Correction.** The resilience teardown waits for both API instances to report PostgreSQL
  and Redis up through nginx. The load script uses the same check before launching users.
- **Verification.** The full rerun passed all 222 existing tests, including T1–T5 and the
  global PostgreSQL audit. A second audit after the suite found zero invariant violations.

### 17. The first load report ended the total-runtime timer before cleanup

- **Evidence.** The initial report printed 6,217 ms before removing its PostgreSQL and Redis
  test data, so the recorded duration omitted part of the run.
- **Correction.** The final report stops the timer after cleanup and the database pool closes.
  The measured total was 4,902 ms. The 3,882 ms workload duration is reported separately.
  See the [recorded run](../../README.md#recorded-run).

## Checks that failed for other reasons

- **Worker crash check, first attempt (phase 2).** The command aimed at the wrong process id, and
  a file path was rewritten by Git Bash, so it proved nothing. Repeated correctly: `worker-1` was
  killed with SIGKILL and restarted by Docker, while `worker-2` kept running.
- **Lint (phase 2).** ESLint reported an invisible byte-order mark inside a pattern in
  `.claude/hooks/archive-session.mjs`. The script works as intended and was left unchanged, because
  the recorder must be preserved. `.claude/` is excluded from linting.
- **Test code, first run (phase 3).** Two type errors in tests written by the AI: a destructuring
  that TypeScript could not prove safe (`tsc` failed), and `expect.any()` matchers that return
  `any` (ESLint failed with `no-unsafe-assignment`). The tests themselves passed. Fixed in the
  tests; no lint rule was relaxed.
- **Browser check of an Arabic id (phase 3).** The first "lookalike" user name the AI chose, the
  Arabic name's bytes read as Latin-1, contained U+0085, a control character, so the client
  correctly refused it before sending. Repeated with an Arabic name whose lookalike has no control
  characters: the two names stayed separate users.
- **Identity regression test, first run (phase 3 audit corrections).** The new test for
  canonically equivalent names failed because of the test, not the server: in its second round,
  the "other" user already had an active hold of their own from the first round, so `/me` was
  not empty. The assertion now checks that the other user's active hold is never the owner's.
- **Lint, same session.** Three errors in the new tests (an untyped query result, and `async`
  functions without `await`). Fixed in the tests; no rule was relaxed.
- **T2 deadline test, first run (phase 4).** The test moved a hold's deadline with two
  `clock_timestamp()` calls in one statement, which return different instants, so PostgreSQL
  refused the row with `holds_last_ten_minutes`. The test now reads the clock once. The
  constraint did its job; the server was not involved.
- **Graceful shutdown test, first run (phase 4).** The AI expected exit code 0 after
  `docker compose stop`. The worker logged `Stopped` and exited well inside the grace period,
  but with 143, because Nest re-raises SIGTERM after its shutdown hooks. The test now requires
  143, the `Stopped` line and a stop under 10 seconds; 137 (SIGKILL after the grace period) would
  fail it. Documented in coordination.md.
- **Test code, phase 4.** A missing type annotation (`tsc`) and an `async` callback without
  `await` (ESLint), both in the new tests. Fixed; no rule was relaxed.
- **Concurrent invariant test, first run (phase 4).** The AI asserted that every round of 30
  ordinary holds would get at least one seat. None did in one round: a release from the previous
  round had reserved the whole section for the waitlist, as designed. The assertion was wrong, not
  the server; the test now requires every hold to answer 201 or 409 and some holds to succeed
  across all rounds, and the effect is listed in the README's known limitations.
- **Final suite run, first attempt (phase 4).** The AI ran `npm test -- --silent=false`. npm
  passed the extra argument to the integration run as a file filter, so vitest found no test
  files and exited 1 after the unit tests had passed. Repeated as plain `npm test`: exit 0.
- **Expiry check in the browser (phase 5).** To shorten a test hold, the AI first changed only
  `expires_at`, then moved `created_at` with a second `clock_timestamp()` call: the phase 4
  mistake again. PostgreSQL refused both with `holds_last_ten_minutes`; reading the clock once
  worked. Only the isolated test event was touched.
- **Phone layout, first browser check (phase 5).** The sticky header took three rows (about
  150 px) of a 375 px wide screen, and notices floating above the page were translucent, so the
  seat map showed through them. The header is now two rows and only sticky on wide screens; the
  notices have opaque tinted backgrounds and outcomes close after 6 seconds.
- **Accessibility, self-review before the first run (phase 5).** The AI's first version
  announced the live count of free seats, which changes every second, and re-read a whole error
  notice on every tick of its Retry-After countdown. Neither reached a test: the count is no
  longer a live region, and the countdown is excluded from announcements.
- **Source text (phase 5).** The Unicode isolates that keep seat ids left to right were written
  into one source file as invisible characters. Replaced with escape sequences in the source; a
  search found no other invisible isolates in the web app.
- **Windows production build (phase 6).** The first web build could not connect to Turbopack's
  PostCSS workers over loopback. An unrestricted retry reused failures from the build cache.
  Moving aside the generated Turbopack caches let `npm run build` pass. A separate production
  build from clean tracked source also passed in Docker.

## Phase 8: final corrections

Session: Claude Code `a712c01a-a569-4ec2-97d3-79466f4e780f`. The final audit is Codex
`01a289c1-ff0a-7dc0-8274-88f79f05d35a`.

### Pool timeouts under the required load (found by the Codex audit)

- **Mistake:** Phase 6 recorded one passing load run and called the system ready. Under the same
  workload the audit saw 94 and 333 HTTP 500s.
- **Cause, measured:** all were `pg-pool` checkout timeouts. `pg_stat_activity` sampling showed
  32 of 40 API connections waiting on section locks while about 2.5 worked. A pool of 6 drained
  at the same rate as 20.
- **Correction:** reject certain failures before locking, fewer statements under the locks,
  checkout timeouts mapped to a retryable 503.
- **Evidence:** reproduced first (11 × 500, p95 6.9 s). Afterwards 11 consecutive passing runs
  at `9f39323` (README, "Load test results"). The new lock-free rejection tests fail against the
  old server (6.2 s waits ending in 503) and pass after the fix.

### Interrupted 201 body and seat order (found by the Codex audit)

- **Mistakes:** the web client resolved an unreadable 2xx body as `null`. It also sent seats in
  picking order while deriving the key from the sorted list, so a reordered retry got 422.
- **Correction:** unreadable or malformed success answers are unknown outcomes, retried with the
  same key. Seats are sent in venue order, the same list the key uses.
- **Evidence:** the new api-client tests fail on the old client. An end-to-end test with the real
  stack shows the replay instead of a second hold or booking. Another test shows that the server
  answers 422 to the old, reordered request.

### Verified on one stack only (Claude)

- **Mistake:** after the pool fix, Claude ran five passing load runs on the long-running stack
  and treated the defect as closed.
- **Found by:** the required fresh-clone verification. Three load requests got the rate
  limiter's 503, and three worker tests failed the same way.
- **Cause, measured:** Redis ran each `EVAL` in 64 µs with an empty slowlog. The 250 ms
  `commandTimeout` includes the API's event-loop stalls (up to 136 ms measured). A stall ending
  in the check phase lets the timer fire before the reply is read.
- **Correction:** timeout 1 s. **Evidence:** the new test fails 3 of 3 runs with 250 ms and
  passes 3 of 3 with 1 s. The fresh-clone suite and load runs then passed.

### A regression test that proved nothing (Claude)

- **Mistake:** the first version of the Redis latency test passed with the broken 250 ms value.
  It blocked the event loop inside a promise continuation, where the waiting reply is read
  before timers run.
- **Found by:** running the test against the old value before trusting it.
- **Correction:** block in `setImmediate`, which reproduces the race. Checked as above.

### Commits made with a failing check (Claude)

- **Mistake:** two commits went in while a check failed: `3976327` (tests typecheck) and
  `df9e98b` (lint). The commit was chained after a piped or `;`-separated check, so the failure
  did not stop it.
- **Found by:** reading the command output after the commit.
- **Correction:** follow-up commits `eed3aaa` and `1dfd059`. Later commits were chained with `&&`
  on each check. History was not rewritten.

### Session archive missed final records (found by the Codex audit)

- **Mistake:** Codex runs its Stop hook before writing `task_complete`, and its SessionEnd hook
  sends no transcript path. Archived Codex copies were 1–7 KB short of the native rollouts.
- **Correction:** `a1f42bd` waits for `task_complete`, finds the rollout by session id, and copies
  reviewer subagent rollouts. **Evidence:** after re-archiving, the four archived copies match the
  native file sizes byte for byte, and three reviewer rollouts were recovered.

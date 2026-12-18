# AI findings

Genuine mistakes made by AI tools on this project, how each was found, and how the correction
was checked. This feeds the README section "Where the AI was wrong". Add an entry only when the
mistake really happened.

Session for all entries so far: Claude Code, `c31070a3-c7e3-4e42-b395-96581c605c72`.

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

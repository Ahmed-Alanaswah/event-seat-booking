# Event Seat Booking Service

The assignment is in `TASK.md`, a private file that is never committed. Read it before doing any work.

## AI session recording (mandatory)

Every AI session in this project is recorded automatically. The `Stop` and `SessionEnd`
hooks in `.claude/settings.json` run `.claude/hooks/archive-session.mjs`, which copies the
original transcript to `.ai-session-raw/claude/`. Codex does the same through
`.codex/hooks.json` into `.ai-session-raw/codex/`.

- At the start of a session, check that the newest entries in
  `.ai-session-raw/claude/archive-log.jsonl` are not errors. If recording is broken, fix it
  before implementing anything.
- When a new phase starts, update `docs/ai-sessions/CURRENT_PHASE` (one line, for example
  `phase-2`). The archiver writes that value into every log entry, which is how sessions are
  tied to phases. Also update the table in `docs/ai-sessions/README.md`.
- Never disable or weaken these hooks, and never edit or delete anything in `.ai-session-raw/`.
- Never commit, push, upload or publish raw transcripts. `.ai-session-raw/` stays in `.gitignore`.
- Only archive sessions started in this project. Do not read other projects' sessions.
- Do not work in a separate git worktree: its archive would live, and be deleted, with it.
- Publish only reviewed copies in `docs/ai-sessions/`, following the steps in its README.
  Redact sensitive information only, mark each redaction as `[REDACTED: reason]`, and keep
  mistakes, failed tests and corrections.
- When an AI mistake is found and its correction verified, add it to
  `docs/ai-sessions/AI_FINDINGS.md` with its evidence. Never invent findings, transcripts or
  test results.

## Working rules for all phases

- Work on one phase at a time and stop for approval at its end.
- Priorities, in order: correct behaviour, tests, professional UI and UX, assessment delivery.
- Do not write educational or learning notes (`docs/learning/`), in any language. Existing
  notes, if any, stay local and are not extended. Reports do not need an educational section.
- Keep the mandatory documents up to date: `README.md`, `DESIGN.md` (at most 2 pages),
  `docs/architecture/`, the session index and `docs/ai-sessions/AI_FINDINGS.md`.
- Keep code readable and well structured. Comment only what the code cannot say itself.
- Follow `docs/architecture/coordination.md` in any code that changes seats, holds or the
  waitlist. Change that document first if the strategy has to change.
- Migrations are SQL files in `apps/server/migrations`. Add new ones; never edit an applied one.
- Commit locally in meaningful steps after checking the staged files for private material. Never
  push, publish or rewrite history without explicit approval.
- Report only checks that were actually run, with their real results.

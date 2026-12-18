# AI sessions

| Location | Contents | In Git |
|----------|----------|--------|
| `.ai-session-raw/claude/`, `.ai-session-raw/codex/` | Original transcripts, unredacted | No |
| `claude/`, `codex/` (this folder) | Reviewed, publication-safe copies | Yes |
| `AI_FINDINGS.md` | Real AI mistakes and their verified corrections | Yes |
| `CURRENT_PHASE` | Phase name stamped on each archive log entry | Yes |

## Session index

| Session | Tool | Phase | Published copy |
|---------|------|-------|----------------|
| `c31070a3-c7e3-4e42-b395-96581c605c72` | Claude Code | Recording setup, Phases 1 to 3 | Not yet |
| `c44f2630-3b17-48ba-9ae5-c5801b8ca4b8` | Claude Code (headless) | Recording setup: live hook check, ended with "Not logged in" | Not yet |
| `01a28918-5d74-7fa3-b0c8-12b0933f20ed` | Codex | Independent audit of phases 1 to 3 (CONDITIONAL GO); hook trust check | Not yet |
| `01a2893a-ecb5-7310-a924-dd7ece5deef0` | Codex | Recording smoke test: two turns, no file changes | Not yet |
| `0ad7b548-02a0-4273-97fb-0b805bf4f8c1` | Claude Code | Phase 3 audit corrections (`phase-3-audit-corrections`), then Phase 4 workers (`phase-4-workers`) | Not yet |
| `6692a407-817f-454e-8620-5e5b63419fe3` | Claude Code | Phase 5 web page (`phase-5-frontend`) | Not yet |
| `01a289ae-7030-7a63-8af7-eafc65fa7b30` | Codex | Phase 5 browser verification and closeout, then Phase 6 integration and load testing (`phase-6-integration-load`) | Private |

## How recording works

`.claude/hooks/archive-session.mjs` runs after every completed turn (`Stop`) and when a
session ends (`SessionEnd`). It copies the transcript byte for byte to
`.ai-session-raw/<tool>/<original file name>`, plus Claude's subagent transcripts and stored
tool outputs. Each run adds a line to `archive-log.jsonl` with the session, phase, commit and
size. One file per session, so sessions never overwrite each other. If a transcript was
rewritten rather than extended, the older copy is kept with a `.superseded` suffix.

Limits:

- `Stop` does not fire when a turn is interrupted or ends in an API error. That turn is
  captured by the next `Stop` or by `SessionEnd`, because the whole file is copied each time.
- The transcript is written asynchronously. The archiver waits up to 5 seconds for the final
  message and logs `finalMessageSeen: false` if it does not appear; the next run completes it.

## Codex

Codex supports project hooks of its own (https://learn.chatgpt.com/docs/hooks), configured in
`.codex/hooks.json`. They are skipped until you trust the project and approve the hooks:
Settings > Hooks in the app, or `/hooks` in the CLI. Open Codex at the repository root.

If hooks are unavailable, name one transcript from this project explicitly:

    node .claude/hooks/archive-session.mjs codex --import <path to rollout .jsonl>

Codex's `/export` command also saves a readable Markdown copy.

## Publishing a session

1. Make a readable copy of the raw transcript in `claude/` or `codex/`. Never edit the raw file.
2. Redact only sensitive information (credentials, tokens, email and account identifiers,
   personal paths), marking each as `[REDACTED: reason]`.
3. Keep mistakes, failed tests and corrections.
4. The repository owner reads the copy, then commits it and updates the index above.

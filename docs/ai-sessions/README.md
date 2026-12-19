# AI sessions

| Location | Contents | In Git |
|----------|----------|--------|
| `.ai-session-raw/claude/`, `.ai-session-raw/codex/` | Original transcripts, unredacted | No |
| `claude/`, `codex/` (this folder) | Reviewed, publication-safe copies | Yes |
| `AI_FINDINGS.md` | Real AI mistakes and their verified corrections | Yes |
| `CURRENT_PHASE` | Phase name stamped on each archive log entry | Yes |

## Session index

In chronological order. Each published copy is rendered by
[render-transcripts.mjs](render-transcripts.mjs) from the raw archive and checked for leaks;
redactions are marked `[REDACTED: reason]`.

| Session | Tool | Phase | Published copy |
|---------|------|-------|----------------|
| `c44f2630` | Claude Code (headless) | Recording setup: live hook check, ended with "Not logged in" | [c44f2630](claude/c44f2630-3b17-48ba-9ae5-c5801b8ca4b8.md) |
| `c31070a3` | Claude Code | Recording setup, Phases 1 to 3 | [c31070a3](claude/c31070a3-c7e3-4e42-b395-96581c605c72.md) |
| `01a28918` | Codex | Independent audit of phases 1 to 3 (CONDITIONAL GO); hook trust check; includes its approval-reviewer subagent | [01a28918](codex/01a28918-5d74-7fa3-b0c8-12b0933f20ed.md) |
| `01a2893a` | Codex | Recording smoke test: two turns, no file changes | [01a2893a](codex/01a2893a-ecb5-7310-a924-dd7ece5deef0.md) |
| `0ad7b548` | Claude Code | Phase 3 audit corrections, then Phase 4 workers | [0ad7b548](claude/0ad7b548-02a0-4273-97fb-0b805bf4f8c1.md) |
| `6692a407` | Claude Code | Phase 5 web page | [6692a407](claude/6692a407-817f-454e-8620-5e5b63419fe3.md) |
| `01a289ae` | Codex | Phase 5 browser verification and closeout, then Phase 6 integration and load testing | [01a289ae](codex/01a289ae-7030-7a63-8af7-eafc65fa7b30.md) |
| `01a289c1` | Codex | Final independent audit at `8023b3e` (NO-GO: pool timeouts, two web retry defects) | [01a289c1](codex/01a289c1-ff0a-7dc0-8274-88f79f05d35a.md) |
| `a712c01a` | Claude Code | Phase 8 final corrections (`phase-8-final-corrections`) | [a712c01a](claude/a712c01a-a569-4ec2-97d3-79466f4e780f.md), partial: see below |

**Rendering rules.** User prompts, assistant messages, tool calls and tool results are kept in
order, mistakes and failed checks included. Not rendered: internal reasoning (encrypted for
Codex) and system or developer instructions. Tool output longer than 6,000 characters, and tool
input longer than 12,000, is cut, and the cut is marked `[TRUNCATED]`. Any message or result
containing the private brief is replaced as a whole. Also redacted: the home directory, user
name, email, account ids, the organisation's name, and anything that looks like a credential.

**Completion records.** The Codex archives were missing their final records (see
AI_FINDINGS.md, Phase 8). They were recovered from the native rollouts through the archiver
before rendering.

**Session `a712c01a`.** Rendered from its archive after the Stop hook of its Phase 8 turn
(archive log: `finalMessageSeen: true` at `a210ed6`), so the copy is complete through that
turn. The later submission-gate turn is archived by its own Stop hook; re-render with
`node docs/ai-sessions/render-transcripts.mjs` to include it.

**Quotes of the brief.** A message or result that copies 8 or more consecutive words of the
private brief is replaced as a whole. That removes a few user prompts and tool results in full;
each is marked.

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

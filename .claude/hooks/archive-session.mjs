// Copies the current AI session transcript, byte for byte, into .ai-session-raw/.
//
//   Hook use:    node archive-session.mjs claude|codex        (hook JSON on stdin)
//   Manual use:  node archive-session.mjs codex --import <transcript file>
//
// Only ever touches the one transcript it is given, and refuses a transcript that
// was not started inside this project. Exits 1 (non-blocking) on failure, never 2,
// because 2 would stop the assistant from finishing its turn.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RAW = path.join(ROOT, '.ai-session-raw');
const WAIT_MS = 5000; // the transcript is written asynchronously and can lag the hook

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sizeOf = (file) => fs.statSync(file).size;

function isInside(child, parent) {
  const rel = path.relative(parent, path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function records(text) {
  return text.split('\n').flatMap((line) => {
    try {
      return line ? [JSON.parse(line)] : [];
    } catch {
      return []; // a line still being written
    }
  });
}

// Claude records carry `cwd`; Codex stores it in the payload of its session_meta record.
function startingDirectory(file) {
  for (const r of records(fs.readFileSync(file, 'utf8'))) {
    const cwd = r.cwd ?? r.payload?.cwd;
    if (cwd) return cwd;
  }
  return null;
}

function lastClaudeText(file) {
  const all = records(fs.readFileSync(file, 'utf8'));
  for (let i = all.length - 1; i >= 0; i--) {
    if (all[i].type !== 'assistant') continue;
    const text = (all[i].message?.content ?? [])
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('');
    if (text.trim()) return text.trim();
  }
  return '';
}

// true: final message seen. false: timed out. null: nothing to check against.
async function waitForTranscript(file, finalMessage) {
  const deadline = Date.now() + WAIT_MS;
  if (finalMessage) {
    while (Date.now() < deadline) {
      const last = lastClaudeText(file);
      if (last && finalMessage.endsWith(last)) return true;
      await sleep(150);
    }
    return false;
  }
  let previous = -1;
  while (Date.now() < deadline && previous !== sizeOf(file)) {
    previous = sizeOf(file);
    await sleep(300);
  }
  return null;
}

// Replace `target` with `source`. If the archived copy holds anything the source no
// longer starts with, keep that older copy under a timestamped name first.
function copyPreserving(source, target, appendOnly) {
  const data = fs.readFileSync(source);
  if (fs.existsSync(target)) {
    const old = fs.readFileSync(target);
    if (old.equals(data)) return data.length;
    if (appendOnly && !data.subarray(0, old.length).equals(old)) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      fs.renameSync(target, `${target}.${stamp}.superseded`);
    }
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, data);
  fs.renameSync(temp, target);
  return data.length;
}

// Claude keeps subagent transcripts and large tool outputs in <session id>/ beside the transcript.
function copySidecars(sourceDir, targetDir) {
  if (!fs.existsSync(sourceDir)) return 0;
  let count = 0;
  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const from = path.join(entry.parentPath, entry.name);
    const to = path.join(targetDir, path.relative(sourceDir, from));
    copyPreserving(from, to, entry.name.endsWith('.jsonl'));
    count++;
  }
  return count;
}

function currentPhase() {
  try {
    return fs.readFileSync(path.join(ROOT, 'docs', 'ai-sessions', 'CURRENT_PHASE'), 'utf8').trim();
  } catch {
    return 'unspecified';
  }
}

function gitHead() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000, windowsHide: true,
    }).trim();
  } catch {
    return null; // no repository or no commit yet
  }
}

function log(tool, entry) {
  fs.mkdirSync(path.join(RAW, tool), { recursive: true });
  fs.appendFileSync(path.join(RAW, tool, 'archive-log.jsonl'),
    JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
}

async function main(tool, args) {
  const input = args[0] === '--import'
    ? { hook_event_name: 'ManualImport', transcript_path: path.resolve(args[1] ?? '') }
    : JSON.parse(fs.readFileSync(0, 'utf8').replace(/^﻿/, ''));
  const event = input.hook_event_name;
  const source = input.transcript_path;

  if (!source || !fs.existsSync(source)) throw new Error(`no transcript at transcript_path: ${source}`);
  const name = path.basename(source);
  const session = input.session_id ?? name.replace(/\.jsonl$/, '');
  if (!name.endsWith('.jsonl') || !name.includes(session)) {
    throw new Error(`transcript ${name} does not belong to session ${session}`);
  }
  const startedIn = startingDirectory(source);
  if (!startedIn || !isInside(startedIn, ROOT)) {
    throw new Error('refused: transcript was not started inside this project');
  }

  // Copy at once, so a hook that is cut short still leaves a record, then again when settled.
  const target = path.join(RAW, tool, name);
  copyPreserving(source, target, true);
  const finalMessageSeen = await waitForTranscript(
    source, tool === 'claude' && event === 'Stop' ? input.last_assistant_message?.trim() : null);
  const bytes = copyPreserving(source, target, true);
  const sidecars = tool === 'claude'
    ? copySidecars(source.replace(/\.jsonl$/, ''), target.replace(/\.jsonl$/, ''))
    : 0;

  log(tool, { event, session, reason: input.reason, phase: currentPhase(), commit: gitHead(), bytes, sidecars, finalMessageSeen });
}

const [tool, ...args] = process.argv.slice(2);
if (tool !== 'claude' && tool !== 'codex') {
  console.error('usage: archive-session.mjs claude|codex [--import <file>]');
  process.exit(1);
}
try {
  await main(tool, args);
} catch (error) {
  console.error(`AI session archive failed: ${error.message}`);
  try { log(tool, { event: 'error', message: error.message }); } catch { /* already reported */ }
  process.exitCode = 1;
}

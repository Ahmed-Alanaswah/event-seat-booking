// Renders the private raw transcripts in .ai-session-raw/ into reviewer-facing Markdown in
// docs/ai-sessions/{claude,codex}/. Never modifies the raw files.
//
//   node docs/ai-sessions/render-transcripts.mjs [claude-session-file-to-read-instead ...]
//
// Redactions are marked [REDACTED: reason]. Long tool results are cut, and the cut is marked.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RAW = path.join(ROOT, '.ai-session-raw');
const OUT = path.join(ROOT, 'docs', 'ai-sessions');
const MAX_RESULT = 6_000;
const MAX_INPUT = 12_000;

const home = os.homedir();
const homeForms = [
  home,
  home.replaceAll('\\', '/'),
  home.replaceAll('\\', '\\\\'),
  '/' + home.replace(/^([A-Za-z]):\\/, (_, d) => d.toLowerCase() + '/').replaceAll('\\', '/'),
  home.replace(/^C:/, 'c:'),
];
const user = path.basename(home);

// Private terms are read at run time, so this committed script names none of them: the git
// author email, and the organisation named on the second line of the private brief (TASK.md).
const email = execFileSync('git', ['config', 'user.email'], { cwd: ROOT, encoding: 'utf8' }).trim();
const emailName = email.split('@')[0] ?? '';
const brief = fs.existsSync(path.join(ROOT, 'TASK.md'))
  ? fs.readFileSync(path.join(ROOT, 'TASK.md'), 'utf8').split('\n')
  : [];
const organisation = (brief.find((line) => line.includes(', ')) ?? '').split(' ')[0] ?? '';
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, (char) => `\\${char}`);

// The private brief: any text containing one of its distinctive lines is replaced as a whole.
const BRIEF_MARKERS = brief.filter((line) => line.trim().length > 40).slice(0, 12);
BRIEF_MARKERS.push('Practical task: Event Seat Booking Service');

// Shorter quotes of the brief: any run of 8 words copied from it.
const GRAM = 8;
const wordsOf = (text) =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
const briefWords = wordsOf(brief.join(' '));
const BRIEF_GRAMS = new Set(
  briefWords
    .slice(0, Math.max(0, briefWords.length - GRAM + 1))
    .map((_, i) => briefWords.slice(i, i + GRAM).join(' ')),
);
const quotesBrief = (text) => {
  const words = wordsOf(text);
  for (let i = 0; i + GRAM <= words.length; i++) {
    if (BRIEF_GRAMS.has(words.slice(i, i + GRAM).join(' '))) return true;
  }
  return false;
};

function redact(text) {
  if (typeof text !== 'string') text = JSON.stringify(text, null, 2) ?? '';
  if (BRIEF_MARKERS.some((marker) => text.includes(marker)) || quotesBrief(text)) {
    return '[REDACTED: contains the private assessment brief (TASK.md)]';
  }
  for (const form of homeForms) text = text.split(form).join('[REDACTED: home dir]');
  return text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (m) =>
      /noreply@anthropic\.com$/.test(m) ? m : '[REDACTED: email]',
    )
    .replace(/\b(user|acct|org)-[A-Za-z0-9]{16,}\b/g, '[REDACTED: account id]')
    .replace(
      /"(creator_account_id|account_id|creator_user_id)":"[^"]+"/g,
      '"$1":"[REDACTED: account id]"',
    )
    .replace(
      /\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abp]-[A-Za-z0-9-]{10,})\b/g,
      '[REDACTED: credential]',
    )
    .replace(
      /(authorization|api[_-]?key|token|secret)(["']?\s*[:=]\s*["']?)[A-Za-z0-9._-]{20,}/gi,
      '$1$2[REDACTED: credential]',
    )
    .replace(
      organisation.length > 3 ? new RegExp(escape(organisation), 'gi') : /$^/,
      '[REDACTED: organisation]',
    )
    .replace(/career-desk[\w-]*/g, '[REDACTED: unrelated project]')
    .replace(
      emailName.length > 5 ? new RegExp(`${escape(emailName.slice(0, 8))}\\w*`, 'gi') : /$^/,
      '[REDACTED: email]',
    )
    .replace(new RegExp(`C--Users-${user}-`, 'g'), '[REDACTED: home dir]-')
    .replace(new RegExp(`\\b${user}\\b`, 'g'), '[REDACTED: user name]');
}

const cut = (text, max) =>
  text.length > max
    ? `${text.slice(0, max)}\n[TRUNCATED: ${text.length - max} more characters]`
    : text;
const fence = (text) => {
  const ticks = text.includes('```') ? '````' : '```';
  return `${ticks}\n${text}\n${ticks}`;
};
const lines = (file) =>
  fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .flatMap((line) => {
      try {
        return line ? [JSON.parse(line)] : [];
      } catch {
        return [];
      }
    });

function renderClaude(file) {
  const out = [];
  for (const r of lines(file)) {
    if (r.type !== 'user' && r.type !== 'assistant') continue;
    const at = r.timestamp ? ` · ${r.timestamp}` : '';
    const content = r.message?.content;
    const blocks =
      typeof content === 'string' ? [{ type: 'text', text: content }] : (content ?? []);
    for (const b of blocks) {
      if (b.type === 'text' && b.text?.trim()) {
        const who = r.type === 'user' ? (r.isMeta ? 'Context' : 'User') : 'Assistant';
        out.push(`### ${who}${at}\n\n${cut(redact(b.text), r.type === 'user' ? 30_000 : 40_000)}`);
      } else if (b.type === 'thinking' || b.type === 'redacted_thinking') {
        out.push(`*[internal reasoning not rendered]*`);
      } else if (b.type === 'tool_use') {
        out.push(`#### Tool call: ${b.name}${at}\n\n${fence(cut(redact(b.input), MAX_INPUT))}`);
      } else if (b.type === 'tool_result') {
        const text = Array.isArray(b.content)
          ? b.content.map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n')
          : b.content;
        out.push(
          `#### Tool result${b.is_error ? ' (error)' : ''}\n\n${fence(cut(redact(text ?? ''), MAX_RESULT))}`,
        );
      }
    }
  }
  return out;
}

function codexText(content) {
  return (content ?? []).map((c) => c.text ?? `[${c.type}]`).join('\n');
}

function renderCodex(file) {
  const out = [];
  for (const r of lines(file)) {
    if (r.type !== 'response_item') continue;
    const p = r.payload;
    const at = r.timestamp ? ` · ${r.timestamp}` : '';
    if (p.type === 'message') {
      if (p.role === 'developer' || p.role === 'system') {
        out.push('*[system and developer instructions not rendered]*');
        continue;
      }
      const text = codexText(p.content);
      if (text.trim())
        out.push(
          `### ${p.role === 'user' ? 'User' : 'Assistant'}${at}\n\n${cut(redact(text), 40_000)}`,
        );
    } else if (p.type === 'reasoning') {
      out.push('*[internal reasoning not rendered]*');
    } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
      out.push(
        `#### Tool call: ${p.name}${at}\n\n${fence(cut(redact(p.arguments ?? p.input ?? ''), MAX_INPUT))}`,
      );
    } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
      const o = typeof p.output === 'string' ? p.output : JSON.stringify(p.output);
      out.push(`#### Tool result\n\n${fence(cut(redact(o ?? ''), MAX_RESULT))}`);
    }
  }
  return out;
}

function write(tool, session, title, parts, note) {
  const header = [
    `# ${title}`,
    '',
    `Tool: ${tool === 'claude' ? 'Claude Code' : 'Codex'} · Session \`${session}\``,
    '',
    'Rendered from the private raw transcript by `render-transcripts.mjs`. Nothing was removed',
    'except what is marked: redactions as `[REDACTED: reason]`, long tool output as `[TRUNCATED]`,',
    'and internal reasoning and system instructions, which are not rendered.',
    note ? `\n${note}` : '',
    '',
  ].join('\n');
  const file = path.join(OUT, tool, `${session}.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, header + '\n' + parts.join('\n\n') + '\n');
  return file;
}

const overrides = new Map(process.argv.slice(2).map((f) => [path.basename(f, '.jsonl'), f]));

for (const name of fs.readdirSync(path.join(RAW, 'claude'))) {
  if (!name.endsWith('.jsonl') || name === 'archive-log.jsonl') continue;
  const session = name.replace('.jsonl', '');
  const source = overrides.get(session) ?? path.join(RAW, 'claude', name);
  const parts = renderClaude(source);
  const subDir = path.join(path.dirname(source), session, 'subagents');
  if (fs.existsSync(subDir)) {
    for (const sub of fs
      .readdirSync(subDir)
      .filter((f) => f.endsWith('.jsonl'))
      .sort()) {
      parts.push(
        `---\n\n## Subagent transcript \`${sub}\`\n`,
        ...renderClaude(path.join(subDir, sub)),
      );
    }
  }
  console.log(
    write(
      'claude',
      session,
      `Claude Code session ${session.slice(0, 8)}`,
      parts,
      overrides.has(session)
        ? 'Rendered from the native transcript while this session was still running: it ends where rendering happened.'
        : '',
    ),
  );
}
for (const [session, source] of overrides) {
  if (fs.existsSync(path.join(RAW, 'claude', `${session}.jsonl`))) continue;
  console.log(
    write(
      'claude',
      session,
      `Claude Code session ${session.slice(0, 8)}`,
      renderClaude(source),
      'Rendered from the native transcript while this session was still running: it ends where rendering happened. Its final archive is made by the Stop hook after this turn.',
    ),
  );
}

for (const name of fs.readdirSync(path.join(RAW, 'codex'))) {
  if (!name.endsWith('.jsonl') || name === 'archive-log.jsonl') continue;
  const session = name.match(/([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/)?.[1] ?? name;
  const parts = renderCodex(path.join(RAW, 'codex', name));
  const subDir = path.join(RAW, 'codex', name.replace('.jsonl', ''));
  if (fs.existsSync(subDir)) {
    for (const sub of fs
      .readdirSync(subDir)
      .filter((f) => f.endsWith('.jsonl'))
      .sort()) {
      parts.push(
        `---\n\n## Approval-reviewer subagent \`${sub}\`\n`,
        ...renderCodex(path.join(subDir, sub)),
      );
    }
  }
  console.log(write('codex', session, `Codex session ${session.slice(0, 8)}`, parts));
}

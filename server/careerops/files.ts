import fs from 'node:fs';
import path from 'node:path';

/**
 * Reading and writing career-ops's files (Part C). career-ops (https://github.com/career-ops-hq/career-ops, MIT) is a
 * folder the owner installs and drives from their own AI command-line tool. This app never copies its code: it reads
 * its inbox, company list and reports, and writes only its own lane inbox. Formats were read from career-ops 1.40.0
 * (TESTED_WITH) on 22 November 2026; every parser here is tolerant, because formats can change between releases.
 */

export const TESTED_WITH = '1.40.0';

/** The lane inbox this app writes inside the career-ops data folder. The owner's own data/pipeline.md is never edited. */
export const LANE_INBOX = 'data/pipeline.tally.md';

/**
 * Where career-ops keeps its data: a `.career-ops-data` marker in the install folder may hold the path of a separate
 * data folder; otherwise the install folder itself.
 */
export function dataRoot(folder: string, override?: string | null): string {
  if (override?.trim()) return path.resolve(override.trim());
  try {
    const marker = fs.readFileSync(path.join(folder, '.career-ops-data'), 'utf8').trim().split(/\r?\n/)[0]?.trim();
    if (marker) {
      const p = path.isAbsolute(marker) ? marker : path.resolve(folder, marker);
      if (fs.existsSync(p) && fs.statSync(p).isDirectory()) return p;
    }
  } catch {
    /* no marker */
  }
  return folder;
}

// ── The inbox (data/pipeline.md) ─────────────────────────────────────────────

export interface InboxItem {
  url: string;
  company: string | null;
  title: string | null;
  location: string | null;
  compensation: string | null;
  /** Labelled extras ("posted: 2026-11-20", "note: …"), keyed by label. */
  extra: Record<string, string>;
}

/** Headings that start the pending list (career-ops accepts several languages). */
const PENDING = /^#{1,6}\s*(pending|pendientes|pendentes|en attente|ausstehend)\b/i;
const HEADING = /^#{1,6}\s+\S/;

/**
 * The pending links: `- [ ] url` or `- [ ] url | company | title | location | pay | label: value …`. Unchecked boxes
 * outside a "Pending" section are read too when the file has no such heading.
 */
export function parseInbox(text: string): InboxItem[] {
  const lines = text.split(/\r?\n/);
  const hasPending = lines.some((l) => PENDING.test(l.trim()));
  let inPending = !hasPending;
  const out: InboxItem[] = [];
  const seen = new Set<string>();
  for (const raw of lines) {
    const line = raw.trim();
    if (HEADING.test(line)) {
      inPending = !hasPending || PENDING.test(line);
      continue;
    }
    if (!inPending) continue;
    const m = /^[-*]\s*\[\s\]\s*(.+)$/.exec(line);
    if (!m) continue;
    const cells = m[1].split('|').map((c) => c.trim());
    const url = cells[0]?.replace(/^<|>$/g, '');
    if (!url || !/^https?:\/\/\S+$/i.test(url) || seen.has(url)) continue;
    seen.add(url);
    const positional: string[] = [];
    const extra: Record<string, string> = {};
    for (const c of cells.slice(1)) {
      const lab = /^([a-z][a-z _-]{1,20}):\s*(.*)$/i.exec(c);
      if (lab && positional.length >= 0 && /^(posted|trust|yrs|note|rank|source|via)$/i.test(lab[1].trim())) extra[lab[1].trim().toLowerCase()] = lab[2].trim();
      else positional.push(c);
    }
    const cell = (i: number) => (positional[i] && positional[i] !== '-' ? positional[i] : null);
    out.push({ url, company: cell(0), title: cell(1), location: cell(2), compensation: cell(3), extra });
  }
  return out;
}

export function readInbox(file: string): InboxItem[] {
  try {
    return parseInbox(fs.readFileSync(file, 'utf8'));
  } catch {
    return [];
  }
}

// ── The company list (portals.yml) ───────────────────────────────────────────

export interface PortalCompany {
  name: string;
  careersUrl: string;
  enabled: boolean;
}

const unquote = (s: string) => {
  const t = s.trim().replace(/\s+#.*$/, '');
  return /^(["']).*\1$/.test(t) ? t.slice(1, -1) : t;
};

/** `{name: X, careers_url: "…", enabled: true}`: a flow mapping on one line. */
function flowMap(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const body = text.trim().replace(/^\{|\}$/g, '');
  // Split on commas outside quotes.
  const parts: string[] = [];
  let cur = '';
  let q: string | null = null;
  for (const ch of body) {
    if (q) {
      cur += ch;
      if (ch === q) q = null;
    } else if (ch === '"' || ch === "'") {
      q = ch;
      cur += ch;
    } else if (ch === ',') {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  for (const p of parts) {
    const i = p.indexOf(':');
    if (i > 0) out[p.slice(0, i).trim()] = unquote(p.slice(i + 1));
  }
  return out;
}

/**
 * The `tracked_companies` list from portals.yml, read without a YAML library: block entries (`- name: X` then indented
 * keys) and flow entries (`- {name: X, careers_url: …}`). Commented-out entries are ignored; `enabled: false` is kept
 * and reported so the import can skip it.
 */
export function parsePortals(text: string): PortalCompany[] {
  const lines = text.split(/\r?\n/);
  const out: PortalCompany[] = [];
  let i = lines.findIndex((l) => /^tracked_companies\s*:/.test(l));
  if (i < 0) return out;
  let entry: Record<string, string> | null = null;
  let entryIndent = -1;
  const flush = () => {
    if (entry?.name && entry.careers_url && /^https?:\/\//i.test(entry.careers_url)) {
      out.push({ name: entry.name.slice(0, 200), careersUrl: entry.careers_url, enabled: !/^(false|no|off)$/i.test(entry.enabled ?? 'true') });
    }
    entry = null;
  };
  for (i += 1; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim() || /^\s*#/.test(raw)) continue;
    const indent = raw.length - raw.trimStart().length;
    if (indent === 0) break; // the next top-level key
    const t = raw.trim();
    if (t.startsWith('- ')) {
      flush();
      entryIndent = indent;
      const rest = t.slice(2).trim();
      if (rest.startsWith('{')) {
        entry = flowMap(rest);
        flush();
      } else {
        entry = {};
        const k = rest.indexOf(':');
        if (k > 0) entry[rest.slice(0, k).trim()] = unquote(rest.slice(k + 1));
      }
    } else if (entry && indent > entryIndent) {
      const k = t.indexOf(':');
      if (k > 0) entry[t.slice(0, k).trim()] = unquote(t.slice(k + 1));
    }
  }
  flush();
  return out;
}

// ── Reports (reports/{###}-{company}-{date}.md) ─────────────────────────────

export interface ParsedReport {
  file: string;
  company: string | null;
  role: string | null;
  url: string | null;
  /** Out of 5. */
  score: number | null;
  legitimacy: string | null;
  decision: string | null;
  archetype: string | null;
  date: string | null;
  summary: string | null;
  /** A short outreach note, when the report holds one. */
  contactNote: string | null;
}

const field = (text: string, name: string): string | null => {
  const m = new RegExp(`^\\s*[-*]?\\s*\\*\\*${name}:?\\*\\*:?\\s*(.+)$`, 'im').exec(text);
  return m ? m[1].trim() : null;
};

/** The first paragraph under a heading that matches. */
function section(text: string, heading: RegExp): string | null {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{2,4}\s/.test(l) && heading.test(l));
  if (start < 0) return null;
  const body: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^#{1,4}\s/.test(l)) break;
    if (!l.trim()) {
      if (body.length) break;
      continue;
    }
    body.push(l.trim().replace(/^[-*>]\s*/, ''));
  }
  const s = body.join(' ').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
  return s || null;
}

/** Read one report. Every field is optional: a report this parser cannot read still shows as "report available". */
export function parseReport(text: string, file: string): ParsedReport {
  const title = /^#\s+(?:Evaluation|Evaluaci[oó]n)\s*:?\s*(.+)$/im.exec(text)?.[1]?.trim() ?? null;
  const [company, role] = title ? title.split(/\s+[—–-]\s+/, 2).map((s) => s.trim()) : [null, null];
  const scoreText = field(text, 'Score');
  const score = scoreText ? Number(/(\d+(?:[.,]\d+)?)\s*\/\s*5/.exec(scoreText)?.[1]?.replace(',', '.') ?? NaN) : NaN;
  const url = field(text, 'URL')?.match(/https?:\/\/[^\s)>\]]+/)?.[0] ?? null;
  const note = section(text, /contact|outreach|contacto|linkedin|message/i);
  return {
    file,
    company: company || null,
    role: role || null,
    url,
    score: Number.isFinite(score) && score >= 0 && score <= 5 ? score : null,
    legitimacy: field(text, 'Legitimacy'),
    decision: field(text, 'Decision'),
    archetype: field(text, 'Archetype'),
    date: field(text, 'Date') ?? /(\d{4}-\d{2}-\d{2})\.md$/.exec(file)?.[1] ?? null,
    summary: (section(text, /verdict|veredicto/i) ?? section(text, /machine summary|summary|resumen/i))?.slice(0, 700) ?? null,
    contactNote: note ? note.slice(0, 300) : null,
  };
}

/** Report files, newest first by name (career-ops numbers them). */
export function listReports(root: string): string[] {
  const dirs = [path.join(root, 'reports')];
  const out: string[] = [];
  for (const d of dirs) {
    try {
      for (const f of fs.readdirSync(d)) if (/\.md$/i.test(f)) out.push(path.join(d, f));
    } catch {
      /* no reports yet */
    }
  }
  return out.sort().reverse();
}

/** Normalised for matching: no scheme, no www, no query or fragment, no trailing slash, lowercase host. */
export function normUrl(u: string): string {
  try {
    const x = new URL(u.trim());
    return `${x.hostname.replace(/^www\./, '').toLowerCase()}${x.pathname.replace(/\/+$/, '')}`;
  } catch {
    return u.trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
  }
}

// ── The lane inbox this app writes ───────────────────────────────────────────

export interface LaneItem {
  url: string;
  company: string;
  title: string;
}

/** Write (replace) the app's own lane inbox. Returns its path. */
export function writeLaneInbox(root: string, items: LaneItem[], now = new Date()): string {
  const file = path.join(root, LANE_INBOX);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const clean = (s: string) => s.replace(/[|\r\n]+/g, ' ').trim();
  const body = [
    '# Pipeline: jobs sent from the job hunter for a deep review',
    '',
    `Written ${now.toISOString().slice(0, 16).replace('T', ' ')} UTC. This file is replaced on every export; your own data/pipeline.md is never touched.`,
    '',
    '## Pending',
    '',
    ...items.map((i) => `- [ ] ${i.url} | ${clean(i.company)} | ${clean(i.title)}`),
    '',
    '## Processed',
    '',
  ].join('\n');
  fs.writeFileSync(file, body);
  return file;
}

// ── Apply mode (modes/apply.md) ──────────────────────────────────────────────
//
// Read from career-ops on 24 November 2026 (main; CHANGELOG top entry 1.40.0):
// - modes/apply.md, Step 8: apply mode writes an additive `## Application Answers` section into the matched report, with
//   `**Date:**`, `**State:** filled` or `**State:** submitted`, and the answers. application-answers.mjs
//   (formatApplicationAnswersSection) renders it as four `###` groups: "Free-text answers" (`1. **Question**` then a
//   `> ` quote block), "Selections made" and "Other field values" (`1. **Question:** value`), and "Files used".
//   "- None captured." is an empty group; "> Not recorded." and "Not recorded" are empty answers.
// - modes/apply.md, top: an unattended run must "never ask, never wait and never submit", and ends with a line such as
//   `needs_confirmation: apply_input {n} questions - answer them, then rerun` (other kinds: blacklist, apply_preflight,
//   posting_closed, liveness_unverified).
// - modes/apply.md, Step 7: its output lists `### 1. [Exact form question]` then `> [response]`, where a field that needs
//   the candidate reads `> Ask candidate: ...`.
// - modes/apply.md, Step 9 and AGENTS.md: once the person confirms, `node set-status.mjs --report <n> Applied` updates
//   data/applications.md; the status cell holds exactly one canonical state from templates/states.yml.

export interface DraftedAnswer {
  question: string;
  /** Empty when career-ops left the field blank for the person. */
  answer: string;
  kind: 'text' | 'choice' | 'field';
}

export interface ApplicationAnswers {
  date: string | null;
  /** "filled" or "submitted" (application-answers.mjs VALID_STATES); anything else is kept as written. */
  state: string | null;
  answers: DraftedAnswer[];
}

const isNotRecorded = (s: string) => /^not recorded\.?$/i.test(s.trim());

/** The `## Application Answers` section of a report, or null when it has none. Tolerant: unknown lines are skipped. */
export function parseApplicationAnswers(text: string): ApplicationAnswers | null {
  const lines = text.split(/\r?\n/);
  let fence = false;
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^ {0,3}(`{3,}|~{3,})/.test(lines[i])) fence = !fence;
    if (!fence && /^ {0,3}##[ \t]+Application Answers\s*$/i.test(lines[i])) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;
  const body: string[] = [];
  for (const l of lines.slice(start + 1)) {
    if (/^ {0,3}#{1,2}(?:[ \t]+|$)/.test(l)) break; // a level-1/2 heading ends it; ### groups stay inside
    body.push(l);
  }
  const out: ApplicationAnswers = { date: null, state: null, answers: [] };
  let group: 'text' | 'choice' | 'field' | 'files' | null = null;
  let cur: DraftedAnswer | null = null;
  const flush = () => {
    if (cur && cur.question) out.answers.push({ ...cur, answer: isNotRecorded(cur.answer) ? '' : cur.answer.trim() });
    cur = null;
  };
  for (const raw of body) {
    const l = raw.trim();
    const meta = /^\*\*(Date|State):\*\*\s*(.+)$/i.exec(l);
    if (meta) {
      if (meta[1].toLowerCase() === 'date') out.date = meta[2].trim();
      else out.state = meta[2].trim().toLowerCase();
      continue;
    }
    const h = /^###\s+(.+)$/.exec(l);
    if (h) {
      flush();
      const name = h[1].toLowerCase();
      group = /free/.test(name) ? 'text' : /select/.test(name) ? 'choice' : /file/.test(name) ? 'files' : /field|other/.test(name) ? 'field' : null;
      continue;
    }
    if (!group || group === 'files') continue;
    if (group === 'text') {
      const q = /^\d+\.\s+\*\*(.+?)\*\*\s*$/.exec(l);
      if (q) {
        flush();
        cur = { question: q[1].trim(), answer: '', kind: 'text' };
      } else if (cur && /^>/.test(l)) {
        const t = l.replace(/^>\s?/, '');
        cur.answer = cur.answer ? `${cur.answer}\n${t}` : t;
      }
      continue;
    }
    const c = /^\d+\.\s+\*\*(.+?):\*\*\s*(.*)$/.exec(l);
    if (c) {
      flush();
      cur = { question: c[1].trim(), answer: c[2].trim(), kind: group };
      flush();
    }
  }
  flush();
  return out;
}

export interface NeedsConfirmation {
  /** apply_input, blacklist, apply_preflight, posting_closed, liveness_unverified, or a kind a later release adds. */
  kind: string;
  /** For apply_input: how many questions career-ops left for the person. */
  count: number | null;
  line: string;
}

/** The last `needs_confirmation:` line in a run's output, or null. */
export function parseNeedsConfirmation(output: string): NeedsConfirmation | null {
  const found = [...output.matchAll(/^[ \t>*`-]*needs_confirmation:\s*([a-z_]+)\b([^\r\n]*)$/gim)];
  const m = found.at(-1);
  if (!m) return null;
  const kind = m[1].toLowerCase();
  const n = kind === 'apply_input' ? /^\s*(\d+)\s+questions?\b/i.exec(m[2])?.[1] : undefined;
  return { kind, count: n !== undefined ? Number(n) : null, line: `needs_confirmation: ${m[1]}${m[2]}`.replace(/`+\s*$/, '').trim().slice(0, 300) };
}

export interface ResponseBlock {
  question: string;
  /** The drafted response, or null when career-ops asks the person. */
  answer: string | null;
  /** What career-ops asks the person, when it does. */
  ask: string | null;
}

/** The `### 1. [Exact form question]` / `> response` blocks apply mode prints (modes/apply.md, Step 7). */
export function parseResponses(output: string): ResponseBlock[] {
  const out: ResponseBlock[] = [];
  let cur: { question: string; lines: string[] } | null = null;
  const flush = () => {
    if (!cur) return;
    const text = cur.lines.join('\n').trim();
    const ask = /^ask (?:the )?candidate:\s*([\s\S]*)$/i.exec(text);
    out.push({ question: cur.question, answer: ask || !text || isNotRecorded(text) ? null : text, ask: ask ? ask[1].trim() || cur.question : null });
    cur = null;
  };
  for (const raw of output.split(/\r?\n/)) {
    const l = raw.trim();
    const q = /^###\s+\d+\.\s+(.+)$/.exec(l);
    if (q) {
      flush();
      cur = { question: q[1].trim(), lines: [] };
      continue;
    }
    if (!cur) continue;
    if (/^>/.test(l)) cur.lines.push(l.replace(/^>\s?/, ''));
    else if (/^(#{1,3}\s|---\s*$|notes:)/i.test(l)) flush();
  }
  flush();
  return out;
}

/** career-ops's states that mean the application went out (templates/states.yml: Applied and the states after it). */
const SENT_STATES = new Set(['applied', 'responded', 'assessment', 'interview', 'offer', 'hired']);
/** The Applied aliases in templates/states.yml. */
const APPLIED_ALIASES = ['aplicado', 'enviada', 'aplicada', 'sent', 'başvuruldu', 'basvuruldu', '已投递', '已申请', '已投遞', '已申請'];

export interface TrackerRow {
  num: string | null;
  /** The report number its Report cell links, e.g. 1 for `[001](../reports/001-...md)`. */
  report: number | null;
  status: string;
  /** True when the status says the application was sent. */
  sent: boolean;
}

/** data/applications.md: a Markdown table whose columns are found by name (#, Status, Report), not by position. */
export function parseTracker(text: string): TrackerRow[] {
  const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const out: TrackerRow[] = [];
  let cols: { num: number; status: number; report: number } | null = null;
  for (const l of text.split(/\r?\n/)) {
    if (!/^\s*\|/.test(l)) {
      cols = null;
      continue;
    }
    const c = cells(l);
    if (!cols) {
      const lower = c.map((x) => x.toLowerCase().replace(/\*/g, ''));
      const status = lower.findIndex((x) => /^(status|estado|state)$/.test(x));
      const report = lower.findIndex((x) => /^(report|informe)$/.test(x));
      if (status >= 0 && report >= 0) cols = { num: lower.indexOf('#'), status, report };
      continue;
    }
    if (c.every((x) => /^:?-{2,}:?$/.test(x))) continue;
    const status = (c[cols.status] ?? '').replace(/\*\*/g, '').trim();
    const cell = c[cols.report] ?? '';
    const n = /\[\s*#?(\d+)\s*\]/.exec(cell)?.[1] ?? /reports\/(\d+)-/.exec(cell)?.[1] ?? null;
    const key = status.toLowerCase();
    out.push({ num: cols.num >= 0 ? (c[cols.num] ?? null) : null, report: n ? Number(n) : null, status, sent: SENT_STATES.has(key) || APPLIED_ALIASES.includes(key) });
  }
  return out;
}

/** The tracker career-ops reads: data/applications.md, else applications.md at the data root (AGENTS.md, "Reading"). */
export function trackerFile(root: string): string | null {
  for (const f of [path.join(root, 'data', 'applications.md'), path.join(root, 'applications.md')]) if (fs.existsSync(f)) return f;
  return null;
}

/** A report's number from its file name (reports/{###}-{company}-{date}.md). */
export function reportNumber(file: string): number | null {
  const m = /^(\d+)-/.exec(path.basename(file));
  return m ? Number(m[1]) : null;
}

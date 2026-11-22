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

import crypto from 'node:crypto';
import type { LeadsConfig } from '../contracts/campaign.ts';
import { all, get, run, setSetting, tx } from '../db.ts';
import { baseDomain, hostOf, isEmployerHost, isFreeMail } from '../inbox/domains.ts';
import { companyKeyOf, contactedRecently, isBlocked, type NotAFit } from './store.ts';

/**
 * Finding leads. Every reason is a record the app already holds, with where it came from and when:
 *   roles_growth  their careers board had more open roles at the last check than at the one before (companies table);
 *   news          funding or a launch from public news, only when the web-search discovery kept the article's URL;
 *   yc            a role listed with Y Combinator startups (jobs from the ycombinator source), with the batch when given;
 *   hn            a post in Hacker News' monthly "Who is hiring" thread (jobs from the hackernews source);
 *   field_roles   roles in the owner's field at the company, none of which was a match to apply to.
 * Nothing is inferred, guessed or written by a model here. A company with no reason the campaign counts is not a lead.
 */

const DAY = 86_400_000;
const RECENT_DAYS = 45;
/** Pipeline states that mean the company is being applied to through the normal route. */
const APPLYING = ['selected', 'writing', 'written', 'filling', 'verified', 'rehearsed', 'submitted', 'needs_you'];

export interface FoundSignal {
  kind: 'roles_growth' | 'news' | 'yc' | 'hn' | 'field_roles';
  title: string;
  detail: string;
  source: string;
  url: string | null;
  at: string;
  jobId: string | null;
}

interface Candidate {
  company: string;
  companyId: string | null;
  domain: string | null;
  blurb: string;
  remote: boolean;
  signals: FoundSignal[];
  /** An address printed in one of their postings, with the posting. */
  posted: { email: string; url: string; where: string } | null;
}

interface JobRow {
  id: string;
  source: string;
  url: string;
  title: string;
  company: string;
  company_id: string | null;
  category: string;
  remote: number;
  posted_at: string | null;
  found_at: string;
  apply_email: string | null;
  tags: string;
  description_text: string | null;
  ai_score: number | null;
  state: string | null;
}

interface CompanyRow {
  id: string;
  name: string;
  domain: string | null;
  careers_url: string | null;
  last_checked_at: string | null;
  open_roles: number | null;
  prev_open_roles: number | null;
  signals: string;
}

const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const parseTags = (s: string) => {
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};
const EMAIL = /^[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[a-z]{2,}$/i;
const NOT_A_COMPANY = /^(hn poster|unknown|multiple|anonymous|stealth|confidential|n\/a)$/i;

/** The company's own web domain, from its own records only (never an ATS or a job board). */
export function ownDomain(c: { domain?: string | null; careersUrl?: string | null; jobUrls?: string[]; emails?: string[] }): string | null {
  const fromHost = (h: string | null | undefined) => (h && isEmployerHost(h) ? baseDomain(h) : null);
  if (c.domain) {
    const h = c.domain.replace(/^https?:\/\//, '').split('/')[0].toLowerCase();
    const d = fromHost(h);
    if (d) return d;
  }
  const fromCareers = fromHost(hostOf(c.careersUrl ?? null));
  if (fromCareers) return fromCareers;
  for (const e of c.emails ?? []) {
    const d = e.split('@')[1]?.toLowerCase();
    if (d && !isFreeMail(d) && isEmployerHost(d)) return baseDomain(d);
  }
  for (const u of c.jobUrls ?? []) {
    const d = fromHost(hostOf(u));
    if (d) return d;
  }
  return null;
}

/** A company's signals from its registry row. */
function registrySignals(c: CompanyRow, nowMs: number): FoundSignal[] {
  const out: FoundSignal[] = [];
  let list: { type?: string; at?: string; detail?: string; from?: number; to?: number; url?: string }[] = [];
  try {
    const v = JSON.parse(c.signals || '[]');
    list = Array.isArray(v) ? v : [];
  } catch {
    list = [];
  }
  const fresh = (at?: string) => !!at && nowMs - Date.parse(at) <= 30 * DAY;
  const jump = [...list].reverse().find((s) => s.type === 'roles_jump' && fresh(s.at) && typeof s.from === 'number' && typeof s.to === 'number');
  if (jump) {
    out.push({
      kind: 'roles_growth',
      title: `${jump.to} roles open, up from ${jump.from}`,
      detail: `Their careers board listed ${jump.from} open roles at one check and ${jump.to} on ${day(jump.at!)}.`,
      source: 'Careers board',
      url: c.careers_url,
      at: jump.at!,
      jobId: null,
    });
  } else if (c.open_roles != null && c.prev_open_roles != null && c.open_roles - c.prev_open_roles >= 2 && c.last_checked_at && fresh(c.last_checked_at)) {
    out.push({
      kind: 'roles_growth',
      title: `${c.open_roles} roles open, up from ${c.prev_open_roles}`,
      detail: `Their careers board listed ${c.prev_open_roles} open roles at the check before and ${c.open_roles} on ${day(c.last_checked_at)}.`,
      source: 'Careers board',
      url: c.careers_url,
      at: c.last_checked_at,
      jobId: null,
    });
  }
  // Funding or a launch only with the article it came from: no URL, no claim.
  for (const s of list) {
    if ((s.type === 'funding' || s.type === 'launch') && s.url && /^https?:\/\//i.test(s.url) && s.detail && fresh(s.at)) {
      out.push({ kind: 'news', title: s.detail.slice(0, 120), detail: s.detail, source: 'Public news', url: s.url, at: s.at!, jobId: null });
    }
  }
  return out;
}

/** The one-line description a YC listing carries ("Maps for delivery fleets"), if any. */
function oneLiner(j: JobRow): string {
  if (j.source !== 'ycombinator') return '';
  const second = (j.description_text ?? '').split('\n').map((s) => s.trim()).filter(Boolean)[1] ?? '';
  return second.length <= 90 && !/·/.test(second) ? second.replace(/\.$/, '') : '';
}

/** Gather every company with at least one sourced reason. Read only. */
export function gatherCandidates(cfg: { categories: string[]; minScore: number; leads: LeadsConfig }, nowMs = Date.now()): Candidate[] {
  const since = new Date(nowMs - RECENT_DAYS * DAY).toISOString();
  const jobs = all<JobRow>(
    `SELECT j.id, j.source, j.url, j.title, j.company, j.company_id, j.category, j.remote, j.posted_at, j.found_at, j.apply_email, j.tags,
            j.description_text, j.ai_score, p.state
       FROM jobs j LEFT JOIN pipeline p ON p.job_id = j.id
      WHERE j.found_at >= ? AND j.status != 'dismissed'
      ORDER BY j.found_at DESC LIMIT 5000`,
    since,
  );
  const byKey = new Map<string, Candidate>();
  const jobsByKey = new Map<string, JobRow[]>();
  const keyOf = (name: string) => companyKeyOf(name);
  const cand = (name: string, companyId: string | null): Candidate => {
    const k = keyOf(name);
    let c = byKey.get(k);
    if (!c) {
      c = { company: name.trim(), companyId, domain: null, blurb: '', remote: false, signals: [], posted: null };
      byKey.set(k, c);
    }
    if (!c.companyId && companyId) c.companyId = companyId;
    return c;
  };
  for (const j of jobs) {
    if (!j.company.trim() || NOT_A_COMPANY.test(j.company.trim())) continue;
    const k = keyOf(j.company);
    jobsByKey.set(k, [...(jobsByKey.get(k) ?? []), j]);
  }

  const inField = (j: JobRow) => !cfg.categories.length || cfg.categories.includes(j.category);

  for (const [k, list] of jobsByKey) {
    const first = list[0];
    const field = list.filter(inField);
    // YC and HN: the listing itself is the record.
    if (cfg.leads.signals.yc) {
      const yc = field.find((j) => j.source === 'ycombinator');
      if (yc) {
        const batch = parseTags(yc.tags).find((t) => /^yc-[a-z]\d{2}$/i.test(t))?.slice(3).toUpperCase();
        const c = cand(yc.company, yc.company_id);
        c.signals.push({
          kind: 'yc',
          title: batch ? `In Y Combinator's ${batch} batch, hiring for ${yc.title}` : `Listed with Y Combinator startups, hiring for ${yc.title}`,
          detail: `${yc.title} at ${yc.company}${batch ? ` (YC ${batch})` : ''}, listed ${day(yc.found_at)}.`,
          source: 'Y Combinator directory',
          url: yc.url,
          at: yc.found_at,
          jobId: yc.id,
        });
        c.blurb ||= oneLiner(yc);
      }
    }
    if (cfg.leads.signals.hn) {
      const hn = field.find((j) => j.source === 'hackernews');
      if (hn) {
        const c = cand(hn.company, hn.company_id);
        const role = hn.title && !/^multiple roles$/i.test(hn.title) ? `, ${hn.title}` : '';
        const at = hn.posted_at ?? hn.found_at;
        c.signals.push({
          kind: 'hn',
          title: `Hiring in a "Who is hiring" post${role}`,
          detail: `They posted in Hacker News' "Who is hiring" thread on ${day(at)}.`,
          source: '"Who is hiring"',
          url: hn.url,
          at,
          jobId: hn.id,
        });
      }
    }
    if (cfg.leads.signals.field_roles && field.length) {
      const applying = list.some((j) => j.state && APPLYING.includes(j.state));
      const nearMisses = field.filter((j) => j.state === 'skipped' || (j.ai_score != null && j.ai_score < cfg.minScore));
      if (!applying && nearMisses.length && nearMisses.length === field.length) {
        const c = cand(first.company, first.company_id);
        const n = field.length;
        c.signals.push({
          kind: 'field_roles',
          title: `${n} role${n === 1 ? '' : 's'} in your field, none an exact match`,
          detail: `${field
            .slice(0, 3)
            .map((j) => j.title)
            .join(', ')}${n > 3 ? ` and ${n - 3} more` : ''}. None was a match to apply to.`,
          source: 'Their postings',
          url: field[0].url,
          at: field[0].found_at,
          jobId: field[0].id,
        });
      }
    }
    const c = byKey.get(k);
    if (c) {
      c.remote ||= list.some((j) => !!j.remote);
      const posted = list.find((j) => j.apply_email && EMAIL.test(j.apply_email.trim()));
      if (posted && !c.posted) c.posted = { email: posted.apply_email!.trim().toLowerCase(), url: posted.url, where: posted.source === 'hackernews' ? 'in the post' : 'in their posting' };
    }
  }

  // Careers boards and news: from the registry.
  const companies = all<CompanyRow>(
    "SELECT id, name, domain, careers_url, last_checked_at, open_roles, prev_open_roles, signals FROM companies WHERE status IN ('active', 'employer') AND (signals != '[]' OR (open_roles IS NOT NULL AND prev_open_roles IS NOT NULL))",
  );
  for (const row of companies) {
    if (NOT_A_COMPANY.test(row.name.trim())) continue;
    const found = registrySignals(row, nowMs).filter((s) => (s.kind === 'roles_growth' ? cfg.leads.signals.roles_growth : cfg.leads.signals.news));
    if (!found.length) continue;
    const k = keyOf(row.name);
    // Growing roles only count when some of their roles are in the owner's field.
    const theirJobs = jobsByKey.get(k) ?? [];
    const relevant = found.filter((s) => s.kind !== 'roles_growth' || theirJobs.some(inField));
    if (!relevant.length) continue;
    const c = cand(row.name, row.id);
    c.companyId = row.id;
    c.signals.push(...relevant);
    c.domain = ownDomain({ domain: row.domain, careersUrl: row.careers_url });
  }

  for (const [k, c] of byKey) {
    const theirJobs = jobsByKey.get(k) ?? [];
    c.domain ||= ownDomain({ jobUrls: theirJobs.map((j) => j.url), emails: c.posted ? [c.posted.email] : [] });
    if (!c.blurb) {
      const role = theirJobs.find(inField)?.title;
      c.blurb = role ? `Hiring for ${role}` : '';
    }
  }
  return [...byKey.values()].filter((c) => c.signals.length);
}

/** One paragraph on why the company is a lead, built from its signals only. */
export function whyText(company: string, signals: FoundSignal[]): string {
  const parts = signals.map((s) => s.title.charAt(0).toLowerCase() + s.title.slice(1));
  const list = parts.length > 1 ? `${parts.slice(0, -1).join('; ')}; and ${parts[parts.length - 1]}` : parts[0];
  const field = signals.some((s) => s.kind === 'field_roles');
  return `${company}: ${list}. ${field ? 'None of their open roles is an exact match for you, so this is a short note, not an application.' : 'No open role of theirs is one you are applying to, so this is a short note, not an application.'}`;
}

/**
 * Add new leads and new signals to existing ones. A company left out (cooldown, "Not this company", already being applied
 * to) is recorded with the reason, for the "Not a fit" list.
 */
export function discoverLeads(campaign: { id: string; config: { categories: string[]; minScore: number; leads: LeadsConfig } }, nowMs = Date.now()): { added: number; updated: number; notAFit: NotAFit[] } {
  const at = new Date(nowMs).toISOString();
  const rejects: NotAFit[] = [];
  let added = 0;
  let updated = 0;
  for (const c of gatherCandidates(campaign.config, nowMs)) {
    const key = companyKeyOf(c.company);
    const existing = get<{ id: string; state: string }>('SELECT id, state FROM leads WHERE company_key = ?', key);
    if (existing) {
      // Known lead: add any signal it does not have yet.
      let n = 0;
      for (const s of c.signals) {
        const dup = get('SELECT 1 FROM lead_signals WHERE lead_id = ? AND kind = ? AND (url IS ? OR title = ?)', existing.id, s.kind, s.url, s.title);
        if (dup) continue;
        run('INSERT INTO lead_signals (id, lead_id, kind, title, detail, source, url, at, job_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', crypto.randomUUID(), existing.id, s.kind, s.title, s.detail, s.source, s.url, s.at, s.jobId);
        n++;
      }
      if (n) updated++;
      continue;
    }
    if (isBlocked(c.company)) {
      rejects.push({ company: c.company, reason: 'You said "Not this company".', at });
      continue;
    }
    const recent = contactedRecently({ company: c.company, companyId: c.companyId }, { nowIso: at, inFlightToo: true });
    if (recent) {
      rejects.push({ company: c.company, reason: `${recent}.`, at });
      continue;
    }
    const id = crypto.randomUUID();
    const signals = [...c.signals].sort((a, b) => b.at.localeCompare(a.at));
    const blurb = [c.blurb, c.remote ? 'remote' : ''].filter(Boolean).join(', ');
    tx(() => {
      run(
        `INSERT INTO leads (id, campaign_id, company_id, company, company_key, domain, blurb, why, state, contact_email, contact_name, contact_url, contact_where, contact_kind, found_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, ?, ?)`,
        id,
        campaign.id,
        c.companyId,
        c.company,
        key,
        c.domain,
        blurb,
        whyText(c.company, signals),
        c.posted?.email ?? null,
        c.posted ? 'Hiring contact' : null,
        c.posted?.url ?? null,
        c.posted?.where ?? null,
        c.posted ? 'posting' : null,
        at,
        at,
      );
      for (const s of signals) {
        run('INSERT INTO lead_signals (id, lead_id, kind, title, detail, source, url, at, job_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', crypto.randomUUID(), id, s.kind, s.title, s.detail, s.source, s.url, s.at, s.jobId);
      }
    });
    added++;
  }
  // The last pass's set-asides, newest first, kept small.
  setSetting('leads.notAFit', rejects.slice(0, 200));
  return { added, updated, notAFit: rejects };
}


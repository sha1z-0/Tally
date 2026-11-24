import { DEFAULT_LEADS, type LeadsConfig } from '../contracts/campaign.ts';
import type { LintResult, TruthResult } from '../contracts/writer.ts';
import { all, get, getSetting, now, run } from '../db.ts';
import { AppError } from '../errors.ts';
import { activityFor, byCompany, companyNameKey, inFlight, recentSubmissions } from '../match/companies.ts';

/**
 * Leads: companies that look like they are hiring people like the owner, with every reason sourced and dated, and the
 * short cold emails the owner reads and sends. This file is the storage and the rules every path shares: the states,
 * the daily cap (counted apart from applications), the 90-day company cooldown (applications and lead emails together)
 * and "Not this company".
 *
 * States: new (found; looking for an address, or waiting for its draft), waiting (no public address), draft (ready for
 * the owner), sent, replied, skipped. "Follow-up due" is a sent lead with no reply after the campaign's follow-up days.
 */

export type LeadState = 'new' | 'waiting' | 'draft' | 'sent' | 'replied' | 'skipped';
export const LEAD_VIEWS = ['all', 'new', 'draft', 'sent', 'followup', 'replied', 'skipped'] as const;
export type LeadView = (typeof LEAD_VIEWS)[number];
export type LeadBucket = Exclude<LeadView, 'all'>;

/** No lead to a company contacted (an application sent or a lead email sent) in this many days. */
export const COOLDOWN_DAYS = 90;
/** Lead emails a day when no campaign says otherwise. */
export const DEFAULT_PER_DAY = DEFAULT_LEADS.perDay;
export const MAX_WORDS = 130;

export interface LeadSignal {
  id: string;
  kind: string;
  title: string;
  detail: string;
  /** Where it was found, in words: "Careers board", "Public news", "Y Combinator directory", '"Who is hiring"', "Their postings". */
  source: string;
  url: string | null;
  at: string;
  jobId: string | null;
}

/** A profile fact an email uses, and the words in the email that carry it (underlined in the interface). */
export interface FactUse {
  factId: string;
  /** The fact's kind (skill, achievement, project...), for the "What you bring" list. */
  kind?: string;
  phrase: string;
  text: string;
  source: string;
}

export interface LeadEmail {
  id: string;
  leadId: string;
  kind: 'first' | 'follow_up';
  status: 'draft' | 'sending' | 'sent' | 'failed';
  to: string | null;
  subject: string;
  body: string;
  edited: boolean;
  facts: FactUse[];
  signals: string[];
  lint: LintResult | null;
  truth: TruthResult | null;
  words: number;
  /** Why it cannot be sent yet, in words. Empty when it can. */
  problems: string[];
  notes: string | null;
  messageId: string | null;
  error: string | null;
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Lead {
  id: string;
  campaignId: string | null;
  companyId: string | null;
  company: string;
  companyKey: string;
  domain: string | null;
  blurb: string;
  why: string;
  state: LeadState;
  bucket: LeadBucket;
  contact: { email: string | null; name: string | null; url: string | null; where: string | null; kind: 'site' | 'posting' | null; checkedAt: string | null };
  skipReason: string | null;
  reply: { messageId: string | null; class: string | null; at: string | null };
  foundAt: string;
  updatedAt: string;
  /** When the first email went out. */
  sentAt: string | null;
  followUp: { days: number; dueAt: string | null; sentAt: string | null; drafted: boolean };
  /** The newest signal, for the list's "Why it fits". */
  top: LeadSignal | null;
  signalCount: number;
}

export interface LeadRow {
  id: string;
  campaign_id: string | null;
  company_id: string | null;
  company: string;
  company_key: string;
  domain: string | null;
  blurb: string;
  why: string;
  state: LeadState;
  contact_email: string | null;
  contact_name: string | null;
  contact_url: string | null;
  contact_where: string | null;
  contact_kind: string | null;
  contact_checked_at: string | null;
  skip_reason: string | null;
  reply_message_id: string | null;
  reply_class: string | null;
  replied_at: string | null;
  found_at: string;
  updated_at: string;
}

interface EmailRow {
  id: string;
  lead_id: string;
  kind: 'first' | 'follow_up';
  status: LeadEmail['status'];
  to_addr: string | null;
  subject: string;
  body: string;
  original: string;
  facts: string;
  signals: string;
  lint: string | null;
  truth: string | null;
  notes: string | null;
  message_id: string | null;
  error: string | null;
  sent_at: string | null;
  created_at: string;
  updated_at: string;
}

const parse = <T>(s: string | null | undefined, fallback: T): T => {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

export const companyKeyOf = (name: string) => companyNameKey(name);

/* ── Campaign settings ─────────────────────────────────────────────── */

/** A campaign's lead settings; campaigns from before leads existed read as off. */
export function leadsConfigFor(campaignId: string | null): LeadsConfig {
  if (!campaignId) return DEFAULT_LEADS;
  const row = get<{ config: string }>('SELECT config FROM campaigns WHERE id = ?', campaignId);
  const cfg = parse<{ leads?: Partial<LeadsConfig> }>(row?.config, {});
  return { ...DEFAULT_LEADS, ...(cfg.leads ?? {}), signals: { ...DEFAULT_LEADS.signals, ...(cfg.leads?.signals ?? {}) } };
}

/** Campaigns (not ended) with leads switched on. */
export function leadCampaigns(): { id: string; name: string; status: string; leads: LeadsConfig }[] {
  return all<{ id: string; name: string; status: string; config: string }>("SELECT id, name, status, config FROM campaigns WHERE status != 'ended' ORDER BY created_at ASC")
    .map((r) => ({ id: r.id, name: r.name, status: r.status, leads: leadsConfigFor(r.id) }))
    .filter((c) => c.leads.enabled);
}

/* ── The daily cap ─────────────────────────────────────────────────── */

/** Local midnight, the same day boundary as Today. */
export function dayStart(nowMs = Date.now()): string {
  const d = new Date(nowMs);
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

/** Lead emails sent today (a send in progress counts: it may already be out). Applications are not counted. */
export function sentToday(nowMs = Date.now()): number {
  return get<{ n: number }>("SELECT COUNT(*) AS n FROM lead_emails WHERE status IN ('sent', 'sending') AND sent_at >= ?", dayStart(nowMs))?.n ?? 0;
}

/** The day's cap: the lead's campaign setting, else the largest among campaigns with leads on, else the default. */
export function dailyCap(campaignId: string | null = null): number {
  if (campaignId) {
    const exists = get('SELECT 1 FROM campaigns WHERE id = ?', campaignId);
    if (exists) return leadsConfigFor(campaignId).perDay;
  }
  const on = leadCampaigns();
  return on.length ? Math.max(...on.map((c) => c.leads.perDay)) : DEFAULT_PER_DAY;
}

/** First drafts written today: drafting costs money, so it stops at the day's cap, and while that many wait unread. */
export function draftsToday(nowMs = Date.now()): number {
  return get<{ n: number }>('SELECT COUNT(*) AS n FROM lead_emails WHERE created_at >= ?', dayStart(nowMs))?.n ?? 0;
}
export function draftsWaiting(): number {
  return get<{ n: number }>("SELECT COUNT(*) AS n FROM lead_emails WHERE status = 'draft'")?.n ?? 0;
}

/* ── Cooldown and blocks ───────────────────────────────────────────── */

export function isBlocked(company: string): boolean {
  return !!get('SELECT 1 FROM lead_blocks WHERE company_key = ?', companyKeyOf(company));
}

export function blockCompany(company: string) {
  run('INSERT OR IGNORE INTO lead_blocks (company_key, company, at) VALUES (?, ?, ?)', companyKeyOf(company), company, now());
}

/**
 * Was this company contacted in the last 90 days: an application sent, or a lead email sent (other than this lead's own)?
 * Returns the reason in words, or null when clear. `inFlightToo` also counts applications under way.
 */
export function contactedRecently(c: { company: string; companyId: string | null; leadId?: string | null }, opts: { nowIso?: string; inFlightToo?: boolean } = {}): string | null {
  const nowIso = opts.nowIso ?? now();
  const ref = { company: c.company, companyId: c.companyId, jobId: c.leadId ? `lead:${c.leadId}` : undefined };
  const hit = activityFor(byCompany(recentSubmissions(COOLDOWN_DAYS, nowIso)), ref);
  if (hit.length) {
    const h = hit[0];
    return `${h.lead ? 'Emailed' : 'Applied to'} ${h.company} on ${h.at.slice(0, 10)}, inside the ${COOLDOWN_DAYS}-day gap between contacts`;
  }
  if (opts.inFlightToo) {
    const busy = activityFor(byCompany(inFlight()), ref);
    if (busy.length) return `An application to ${busy[0].company} is under way`;
  }
  return null;
}

/* ── Reading ───────────────────────────────────────────────────────── */

function bucketOf(r: LeadRow, sentAt: string | null, followSent: boolean, followDraft: boolean, days: number, nowMs: number): LeadBucket {
  if (r.state === 'replied') return 'replied';
  if (r.state === 'skipped') return 'skipped';
  if (r.state === 'draft') return 'draft';
  if (r.state === 'sent') {
    const due = !!sentAt && !followSent && (followDraft || Date.parse(sentAt) + days * 86_400_000 <= nowMs);
    return due ? 'followup' : 'sent';
  }
  return 'new';
}

function signalOf(r: { id: string; kind: string; title: string; detail: string; source: string; url: string | null; at: string; job_id: string | null }): LeadSignal {
  return { id: r.id, kind: r.kind, title: r.title, detail: r.detail, source: r.source, url: r.url, at: r.at, jobId: r.job_id };
}

export function toLead(r: LeadRow, nowMs = Date.now()): Lead {
  const first = get<{ sent_at: string | null }>("SELECT sent_at FROM lead_emails WHERE lead_id = ? AND kind = 'first' AND status IN ('sent', 'sending') ORDER BY sent_at ASC LIMIT 1", r.id);
  const follow = get<{ status: string; sent_at: string | null }>("SELECT status, sent_at FROM lead_emails WHERE lead_id = ? AND kind = 'follow_up' ORDER BY created_at DESC LIMIT 1", r.id);
  const followSent = !!follow && (follow.status === 'sent' || follow.status === 'sending');
  const days = leadsConfigFor(r.campaign_id).followUpDays;
  const sentAt = first?.sent_at ?? null;
  const sig = get<Parameters<typeof signalOf>[0]>('SELECT * FROM lead_signals WHERE lead_id = ? ORDER BY at DESC LIMIT 1', r.id);
  const n = get<{ n: number }>('SELECT COUNT(*) AS n FROM lead_signals WHERE lead_id = ?', r.id)?.n ?? 0;
  return {
    id: r.id,
    campaignId: r.campaign_id,
    companyId: r.company_id,
    company: r.company,
    companyKey: r.company_key,
    domain: r.domain,
    blurb: r.blurb,
    why: r.why,
    state: r.state,
    bucket: bucketOf(r, sentAt, followSent, !!follow && follow.status === 'draft', days, nowMs),
    contact: {
      email: r.contact_email,
      name: r.contact_name,
      url: r.contact_url,
      where: r.contact_where,
      kind: r.contact_kind === 'site' || r.contact_kind === 'posting' ? r.contact_kind : null,
      checkedAt: r.contact_checked_at,
    },
    skipReason: r.skip_reason,
    reply: { messageId: r.reply_message_id, class: r.reply_class, at: r.replied_at },
    foundAt: r.found_at,
    updatedAt: r.updated_at,
    sentAt,
    followUp: { days, dueAt: sentAt ? new Date(Date.parse(sentAt) + days * 86_400_000).toISOString() : null, sentAt: followSent ? (follow?.sent_at ?? null) : null, drafted: follow?.status === 'draft' },
    top: sig ? signalOf(sig) : null,
    signalCount: n,
  };
}

export function leadRow(id: string): LeadRow | undefined {
  return get<LeadRow>('SELECT * FROM leads WHERE id = ?', id);
}

export function requireLead(id: string): LeadRow {
  const r = leadRow(id);
  if (!r) throw new AppError(404, 'NOT_FOUND', 'No such lead.');
  return r;
}

export function getLead(id: string): Lead | null {
  const r = leadRow(id);
  return r ? toLead(r) : null;
}

export function signalsFor(leadId: string): LeadSignal[] {
  return all<Parameters<typeof signalOf>[0]>('SELECT * FROM lead_signals WHERE lead_id = ? ORDER BY at DESC', leadId).map(signalOf);
}

export function toEmail(r: EmailRow, problems: string[]): LeadEmail {
  const facts = parse<FactUse[]>(r.facts, []);
  return {
    id: r.id,
    leadId: r.lead_id,
    kind: r.kind,
    status: r.status,
    to: r.to_addr,
    subject: r.subject,
    body: r.body,
    edited: !!r.original && r.original.trim() !== r.body.trim(),
    facts,
    signals: parse<string[]>(r.signals, []),
    lint: parse<LintResult | null>(r.lint, null),
    truth: parse<TruthResult | null>(r.truth, null),
    words: (r.body.match(/[A-Za-z0-9][A-Za-z0-9'’.-]*/g) ?? []).length,
    problems,
    notes: r.notes,
    messageId: r.message_id,
    error: r.error,
    sentAt: r.sent_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function emailRow(id: string): EmailRow | undefined {
  return get<EmailRow>('SELECT * FROM lead_emails WHERE id = ?', id);
}

export function emailRows(leadId: string): EmailRow[] {
  return all<EmailRow>('SELECT * FROM lead_emails WHERE lead_id = ? ORDER BY created_at ASC', leadId);
}

export type { EmailRow };

/** The list, newest first, with counts per bucket. */
export function listLeads(opts: { view?: LeadView; q?: string | null; campaignId?: string | null; limit?: number } = {}, nowMs = Date.now()) {
  const where: string[] = [];
  const params: string[] = [];
  if (opts.campaignId) {
    where.push('campaign_id = ?');
    params.push(opts.campaignId);
  }
  if (opts.q?.trim()) {
    where.push('LOWER(company) LIKE ?');
    params.push(`%${opts.q.trim().toLowerCase().replace(/[%_]/g, '')}%`);
  }
  const rows = all<LeadRow>(`SELECT * FROM leads ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY found_at DESC, id ASC LIMIT 2000`, ...params);
  const leads = rows.map((r) => toLead(r, nowMs));
  const counts: Record<LeadView, number> = { all: leads.length, new: 0, draft: 0, sent: 0, followup: 0, replied: 0, skipped: 0 };
  for (const l of leads) counts[l.bucket]++;
  const view = opts.view ?? 'all';
  // Needs the owner first (drafts, then follow-ups), then the rest newest first: the order the list is read in.
  const RANK: Record<LeadBucket, number> = { draft: 0, followup: 1, replied: 2, sent: 3, new: 4, skipped: 5 };
  const shown = (view === 'all' ? leads : leads.filter((l) => l.bucket === view)).sort((a, b) => RANK[a.bucket] - RANK[b.bucket] || b.foundAt.localeCompare(a.foundAt));
  return { counts, needsYou: counts.draft + counts.followup, rows: shown.slice(0, Math.min(opts.limit ?? 100, 500)) };
}

/** Companies the last discovery pass looked at and left out, each with the reason. */
export interface NotAFit {
  company: string;
  reason: string;
  at: string;
}
export function notAFit(): NotAFit[] {
  return getSetting<NotAFit[]>('leads.notAFit', []);
}

export function touch(id: string, patch: Partial<Record<keyof LeadRow, string | null>>) {
  const keys = Object.keys(patch) as (keyof LeadRow)[];
  if (!keys.length) return;
  run(`UPDATE leads SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...keys.map((k) => patch[k] ?? null), now(), id);
}

import type { FastifyInstance } from 'fastify';
import { aiSettings, apiKey, monthSpend } from '../ai/claude.ts';
import { all, get } from '../db.ts';
import { listCampaigns } from '../campaign/campaigns.ts';
import { getEngine } from '../campaign/index.ts';
import { handDeadline, READY_PREFIX } from '../campaign/lanes.ts';
import { listUnknown } from '../profile/unknown.ts';
import { json } from './util.ts';

/**
 * The Today screen's read model (Tally redesign, Phase 2). Read-only: it only
 * reads other modules' tables and exported functions.
 *
 *   GET /api/today   the count strip, the needs-you queue, jobs in progress, spend and recent events
 */

/** How far a job found today got, for its line in the count strip. */
export type Furthest = 'found' | 'scored' | 'picked' | 'written' | 'sent' | 'held';

const PICKED = new Set(['selected', 'writing']);
const WRITTEN = new Set(['written', 'filling', 'verified', 'rehearsed']);
/** Pipeline states where a campaign is still working the job; a draft there is waiting its turn, not waiting on the owner. */
const CAMPAIGN_HOLDS = ['selected', 'writing', 'written', 'filling', 'verified', 'rehearsed', 'submitted', 'needs_you'];
const IN_PROGRESS = ['selected', 'writing', 'written', 'filling', 'verified', 'needs_you'];
/** Replies that want the owner; the same rule as the shell's inbox badge. */
const REPLY_WANTS_YOU = "COALESCE(json_extract(m.data, '$.done'), 0) = 0 AND (m.class IN ('interview_invite', 'assessment', 'offer', 'recruiter_question') OR COALESCE(json_extract(m.data, '$.needsReview'), 0) = 1)";
const STRIP_CAP = 3000;

export function furthest(state: string | null, scored: boolean, appStatus: string | null): Furthest {
  if (state === 'submitted' || appStatus === 'sent') return 'sent';
  if (state === 'needs_you') return 'held';
  if (state && WRITTEN.has(state)) return 'written';
  if (state && PICKED.has(state)) return 'picked';
  return scored ? 'scored' : 'found';
}

export const isCaptcha = (text: string | null | undefined) => !!text && /captcha|recaptcha|hcaptcha|turnstile|are you (a )?human|verify you are/i.test(text);

export type QueueItem =
  | { kind: 'reply'; id: string; at: string; title: string; detail: string; replyClass: string; interview: boolean; href: string }
  | { kind: 'question'; id: string; at: string; question: string; fieldKind: string; options: string[]; jobId: string | null; title: string | null; company: string | null; unblocks: number }
  | { kind: 'captcha' | 'finish'; id: string; at: string; jobId: string; applicationId: string | null; title: string; company: string; detail: string | null; channel: string | null; url: string }
  | { kind: 'draft'; id: string; at: string; jobId: string; applicationId: string; title: string; company: string }
  /** A by-hand job written (and its form filled, when the bot can open it) and waiting for the owner to apply. */
  | {
      kind: 'ready';
      id: string;
      at: string;
      jobId: string;
      applicationId: string | null;
      title: string;
      company: string;
      grade: string | null;
      /** form: the form is filled, open it and press Submit; paste: apply on the site with the ready-to-paste view; email: read and send. */
      how: 'form' | 'paste' | 'email';
      detail: string;
      /** When the 48-hour clock runs out; null when it is off. */
      deadline: string | null;
      url: string;
    };

// Interview replies first, then the best-graded jobs waiting for the owner, then what unblocks the most work.
const RANK = (q: QueueItem) =>
  q.kind === 'reply' ? (q.interview ? 0 : 6) : q.kind === 'ready' ? 1 : q.kind === 'question' ? 2 : q.kind === 'captcha' ? 3 : q.kind === 'finish' ? 4 : 5;

/** Everything only the owner can do, in the order the plan gives (section 5, Today). */
export function needsYouQueue(): QueueItem[] {
  const out: QueueItem[] = [];

  for (const m of all<{ id: string; from_addr: string; subject: string; received_at: string; class: string; data: string; title: string | null; company: string | null }>(
    `SELECT m.id, m.from_addr, m.subject, m.received_at, m.class, m.data, j.title, j.company
       FROM inbox_messages m LEFT JOIN applications a ON a.id = m.application_id LEFT JOIN jobs j ON j.id = a.job_id
      WHERE ${REPLY_WANTS_YOU} ORDER BY m.received_at DESC LIMIT 50`,
  )) {
    const d = json<{ summary?: string; company?: string | null; role?: string | null }>(m.data, {});
    const who = m.company || d.company || m.from_addr.replace(/<.*>/, '').trim() || 'Someone';
    out.push({
      kind: 'reply',
      id: m.id,
      at: m.received_at,
      title: `${who} replied`,
      detail: d.summary || m.subject,
      replyClass: m.class,
      interview: m.class === 'interview_invite' || m.class === 'offer' || m.class === 'assessment',
      href: `#/inbox?message=${encodeURIComponent(m.id)}`,
    });
  }

  // One item per distinct question: answering it answers every open twin.
  const seen = new Set<string>();
  const questionJobs = new Set<string>();
  for (const q of listUnknown('open')) {
    if (q.jobId) questionJobs.add(q.jobId);
    if (seen.has(q.questionNorm)) continue;
    seen.add(q.questionNorm);
    out.push({
      kind: 'question',
      id: q.id,
      at: q.createdAt,
      question: q.questionRaw,
      fieldKind: q.fieldKind,
      options: q.options,
      jobId: q.jobId,
      title: q.job?.title ?? null,
      company: q.job?.company ?? null,
      unblocks: q.duplicates,
    });
  }

  // Forms handed back: the campaign's needs_you jobs, and hand-made applications waiting to be finished.
  for (const r of all<{ job_id: string; title: string; company: string; url: string; last_error: string | null; p_updated: string | null; app_id: string | null; app_status: string | null; channel: string | null; reason: string | null; a_updated: string | null; lane: string | null; grade: string | null }>(
    `SELECT j.id AS job_id, j.title, j.company, j.url, p.last_error, p.updated_at AS p_updated, p.lane, j.ai_grade AS grade,
            a.id AS app_id, a.status AS app_status, a.channel, COALESCE(a.reason, a.error) AS reason, a.updated_at AS a_updated
       FROM jobs j
       LEFT JOIN pipeline p ON p.job_id = j.id
       LEFT JOIN applications a ON a.id = (SELECT x.id FROM applications x WHERE x.job_id = j.id ORDER BY x.updated_at DESC LIMIT 1)
      WHERE j.id IN (SELECT job_id FROM pipeline WHERE state = 'needs_you' UNION SELECT job_id FROM applications WHERE status = 'needs_you')
        -- A campaign job follows its pipeline row: once re-queued, an old needs_you application is stale.
        AND (p.state = 'needs_you' OR p.state IS NULL)
      LIMIT 200`,
  )) {
    const detail = r.reason || r.last_error;
    // By hand: the owner fills the form themselves, so an open question on it is answered there, not held back.
    if (r.lane === 'hand' && detail?.startsWith(READY_PREFIX)) {
      const how = get<{ status: string }>("SELECT status FROM campaign_steps WHERE job_id = ? AND step = 'ready' ORDER BY id DESC LIMIT 1", r.job_id)?.status;
      out.push({
        kind: 'ready',
        id: r.job_id,
        at: r.a_updated || r.p_updated || '',
        jobId: r.job_id,
        applicationId: r.app_id,
        title: r.title,
        company: r.company,
        grade: r.grade,
        how: how === 'form' || how === 'email' ? how : 'paste',
        detail: detail.slice(READY_PREFIX.length).trim(),
        deadline: handDeadline(r.job_id),
        url: r.url,
      });
      continue;
    }
    if (questionJobs.has(r.job_id)) continue;
    out.push({
      kind: isCaptcha(detail) ? 'captcha' : 'finish',
      id: r.job_id,
      at: r.a_updated || r.p_updated || '',
      jobId: r.job_id,
      applicationId: r.app_id,
      title: r.title,
      company: r.company,
      detail,
      channel: r.channel,
      url: r.url,
    });
  }

  for (const d of all<{ id: string; job_id: string; title: string; company: string; updated_at: string }>(
    `SELECT a.id, a.job_id, j.title, j.company, a.updated_at
       FROM applications a JOIN jobs j ON j.id = a.job_id LEFT JOIN pipeline p ON p.job_id = a.job_id
      WHERE a.status = 'draft' AND (p.state IS NULL OR p.state NOT IN (${CAMPAIGN_HOLDS.map(() => '?').join(',')}))
      ORDER BY a.updated_at DESC LIMIT 50`,
    ...CAMPAIGN_HOLDS,
  )) {
    out.push({ kind: 'draft', id: d.id, at: d.updated_at, jobId: d.job_id, applicationId: d.id, title: d.title, company: d.company });
  }

  const unblocks = (q: QueueItem) => (q.kind === 'question' ? q.unblocks : 0);
  return out.sort((a, b) => RANK(a) - RANK(b) || unblocks(b) - unblocks(a) || b.at.localeCompare(a.at));
}

function localMidnight(now: Date) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

function monthStart(now: Date) {
  // The same month boundary monthSpend() uses.
  const d = new Date(now);
  d.setUTCDate(1);
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

const money = (n: number) => Math.round(n * 100) / 100;

export function todayView(now = new Date()) {
  const since = localMidnight(now);

  const stripRows = all<{ id: string; title: string; company: string; found_at: string; scored: number; state: string | null; app_status: string | null }>(
    `SELECT j.id, j.title, j.company, j.found_at, (j.ai_score IS NOT NULL) AS scored, p.state,
            (SELECT a.status FROM applications a WHERE a.job_id = j.id ORDER BY a.updated_at DESC LIMIT 1) AS app_status
       FROM jobs j LEFT JOIN pipeline p ON p.job_id = j.id
      WHERE j.found_at >= ? ORDER BY j.found_at ASC LIMIT ?`,
    since,
    String(STRIP_CAP),
  );
  const strip = stripRows.map((r) => ({ jobId: r.id, title: r.title, company: r.company, foundAt: r.found_at, furthest: furthest(r.state, !!r.scored, r.app_status) }));
  const foundToday = get<{ n: number }>('SELECT COUNT(*) AS n FROM jobs WHERE found_at >= ?', since)?.n ?? 0;
  const tally = (...ks: Furthest[]) => strip.filter((s) => ks.includes(s.furthest)).length;

  const queue = needsYouQueue();

  const inProgress = all<{ job_id: string; state: string; updated_at: string; title: string; company: string; score: number | null; sent_at: string | null; campaign_name: string | null }>(
    `SELECT p.job_id, p.state, p.updated_at, j.title, j.company, j.ai_score AS score, c.name AS campaign_name,
            (SELECT a.sent_at FROM applications a WHERE a.job_id = p.job_id AND a.sent_at IS NOT NULL ORDER BY a.sent_at DESC LIMIT 1) AS sent_at
       FROM pipeline p JOIN jobs j ON j.id = p.job_id LEFT JOIN campaigns c ON c.id = p.campaign_id
      WHERE p.state IN (${IN_PROGRESS.map(() => '?').join(',')}) OR (p.state IN ('submitted', 'rehearsed') AND p.updated_at >= ?)
      ORDER BY p.updated_at DESC LIMIT 12`,
    ...IN_PROGRESS,
    since,
  ).map((r) => ({ jobId: r.job_id, state: r.state, updatedAt: r.updated_at, title: r.title, company: r.company, score: r.score, sentAt: r.sent_at, campaignName: r.campaign_name }));

  const month = monthSpend();
  const budget = aiSettings().monthlyBudgetUsd;
  const sentThisMonth = get<{ n: number }>("SELECT COUNT(*) AS n FROM applications WHERE status = 'sent' AND sent_at >= ?", monthStart(now))?.n ?? 0;
  const todayUsd = Number(get<{ t: number }>('SELECT COALESCE(SUM(cost_usd), 0) AS t FROM ai_usage WHERE ts >= ?', since)?.t ?? 0);

  // When the next scout and the next application are due, across running campaigns.
  const engine = getEngine();
  const soonest = (xs: (string | null)[]) => xs.filter((x): x is string => !!x && x !== 'soon').sort()[0] ?? (xs.includes('soon') ? 'soon' : null);
  const stats = listCampaigns('active').map((c) => engine.campaignStats(c));

  return {
    date: now.toISOString(),
    since,
    totals: { found: foundToday, scored: tally('scored', 'picked', 'written', 'sent', 'held'), picked: tally('picked', 'written', 'sent', 'held'), sent: tally('sent'), needYou: queue.length },
    strip,
    stripCapped: foundToday > strip.length,
    queue,
    inProgress,
    spend: { today: money(todayUsd), month: money(month), budget, sentThisMonth, perSent: sentThisMonth ? money(month / sentThisMonth) : null, overBudget: budget > 0 && month >= budget },
    recent: all<{ id: number; ts: string; kind: string; message: string; jobId: string | null }>('SELECT id, ts, kind, message, job_id AS jobId FROM events ORDER BY ts DESC, id DESC LIMIT 6'),
    next: { scoutAt: soonest(stats.map((s) => s.nextScoutAt)), applyAt: soonest(stats.map((s) => s.nextApplyAt)), openAt: stats.every((s) => !s.activeHours.open) ? soonest(stats.map((s) => s.activeHours.nextOpenAt)) : null },
    setup: { apiKey: !!apiKey() },
  };
}

export async function todayRoutes(app: FastifyInstance) {
  app.get('/api/today', async () => todayView());
}

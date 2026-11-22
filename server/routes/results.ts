import type { FastifyInstance } from 'fastify';
import { z } from 'zod/v4';
import { all, getSetting } from '../db.ts';
import { imapPassword, inboxSettings } from '../inbox/settings.ts';
import { body } from './util.ts';

/**
 * Part B5: the Results view (Campaigns, Reports). Applications sent, replies and interviews, split by lane, by source and
 * by grade: the evidence for moving the by-hand cut-off. Read only.
 *
 *   GET /api/results?campaignId=<id>&days=<n>
 *
 * Replies come from the mailbox (server/inbox): with no mailbox connected the reply counts are not known, and the view
 * says so instead of showing zeros as if they were real.
 */

const INTERVIEW = ['interview_invite', 'assessment', 'offer'];

export interface ResultRow {
  key: string;
  label: string;
  sent: number;
  replied: number;
  interviews: number;
  rejections: number;
  /** Replies per sent, 0 to 1; null below MIN_FOR_RATE sent (too few to mean anything). */
  replyRate: number | null;
  interviewRate: number | null;
}

export interface ResultsView {
  since: string | null;
  campaignId: string | null;
  mailbox: { connected: boolean; lastPoll: string | null };
  totals: ResultRow;
  byLane: ResultRow[];
  bySource: ResultRow[];
  byGrade: ResultRow[];
  /** Fewer than this many sent and a rate is not shown. */
  minForRate: number;
}

export const MIN_FOR_RATE = 5;

interface Row {
  lane: string | null;
  source: string;
  grade: string | null;
  replied: number | null;
  reply_class: string | null;
}

const LANE_LABEL: Record<string, string> = { hand: 'By hand', auto: 'Applies itself', before: 'Before lanes' };
const LANE_ORDER = ['hand', 'auto', 'before'];
const GRADE_ORDER = ['S', 'A', 'B', 'C', 'D', 'none'];

function tally(key: string, label: string, rows: Row[]): ResultRow {
  const sent = rows.length;
  const replied = rows.filter((r) => r.replied === 1).length;
  const interviews = rows.filter((r) => r.reply_class && INTERVIEW.includes(r.reply_class)).length;
  const rejections = rows.filter((r) => r.reply_class === 'rejection').length;
  const rate = (n: number) => (sent >= MIN_FOR_RATE ? Math.round((n / sent) * 1000) / 1000 : null);
  return { key, label, sent, replied, interviews, rejections, replyRate: rate(replied), interviewRate: rate(interviews) };
}

function split(rows: Row[], keyOf: (r: Row) => string, labelOf: (k: string) => string, order?: string[]): ResultRow[] {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const k = keyOf(r);
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const out = [...groups.entries()].map(([k, rs]) => tally(k, labelOf(k), rs));
  return order ? out.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)) : out.sort((a, b) => b.sent - a.sent || a.label.localeCompare(b.label));
}

/** Source ids as the owner reads them ("greenhouse" → "Greenhouse", "hn_hiring" → "Hn hiring"). */
const sourceLabel = (s: string) => {
  const t = s.replace(/[_-]+/g, ' ').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : 'Unknown';
};

export function resultsView(opts: { campaignId?: string | null; days?: number | null } = {}): ResultsView {
  const since = opts.days ? new Date(Date.now() - opts.days * 86_400_000).toISOString() : null;
  const where = ["a.status IN ('sent', 'submitted')", 'a.sent_at IS NOT NULL'];
  const params: string[] = [];
  if (opts.campaignId) {
    where.push('a.campaign_id = ?');
    params.push(opts.campaignId);
  }
  if (since) {
    where.push('a.sent_at >= ?');
    params.push(since);
  }
  const rows = all<Row>(
    `SELECT a.lane, j.source, j.ai_grade AS grade, o.replied, o.reply_class
       FROM applications a JOIN jobs j ON j.id = a.job_id LEFT JOIN outcomes o ON o.application_id = a.id
      WHERE ${where.join(' AND ')}`,
    ...params,
  );
  const s = inboxSettings();
  const connected = !!(process.env.BUREAU_INBOX_EML_DIR || (s.enabled && s.host && s.user && imapPassword()));
  return {
    since,
    campaignId: opts.campaignId ?? null,
    mailbox: { connected, lastPoll: getSetting<string | null>('inbox.lastPoll', null) },
    totals: tally('all', 'All', rows),
    byLane: split(rows, (r) => (r.lane === 'hand' || r.lane === 'auto' ? r.lane : 'before'), (k) => LANE_LABEL[k] ?? k, LANE_ORDER),
    bySource: split(rows, (r) => r.source || 'unknown', sourceLabel),
    byGrade: split(rows, (r) => r.grade || 'none', (k) => (k === 'none' ? 'Not graded' : k), GRADE_ORDER),
    minForRate: MIN_FOR_RATE,
  };
}

const Query = z.object({ campaignId: z.string().max(80).optional(), days: z.coerce.number().int().min(1).max(3650).optional() });

export async function resultsRoutes(app: FastifyInstance) {
  app.get('/api/results', async (req) => {
    const q = body(Query, req.query);
    return resultsView({ campaignId: q.campaignId ?? null, days: q.days ?? null });
  });
}

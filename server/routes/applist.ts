import type { FastifyInstance } from 'fastify';
import { z } from 'zod/v4';
import { all, get } from '../db.ts';
import { body } from './util.ts';
import { handDeadline } from '../campaign/lanes.ts';

/**
 * The Applications table's read model (Tally redesign, Phase 3). Read-only.
 *
 *   GET /api/applications/table   one row per job that passed the checks, newest first
 *     ?view=all|auto|hand|needs|sent|skipped  &q=  &campaignId=<id>|none  &limit=  &offset=
 *   auto and hand are the two lanes (Part B): campaign jobs that apply themselves, and the ones the owner applies to.
 *
 * A campaign job follows its pipeline row; a job outside campaigns (written by hand) follows
 * its latest application. "Skipped" is the set-aside list, each with its reason.
 */

/** Pipeline states of a job that passed the checks and was picked. */
const WORKED = ['selected', 'writing', 'written', 'filling', 'verified', 'needs_you', 'submitted', 'rehearsed', 'failed'];
/** States where a campaign still holds the job, so a draft there is waiting its turn. */
const CAMPAIGN_HOLDS = ['selected', 'writing', 'written', 'filling', 'verified', 'rehearsed', 'submitted', 'needs_you'];

const list = (xs: string[]) => xs.map((x) => `'${x}'`).join(',');

// The latest application for a job, its newest reply, and whether a form question is open.
const COLUMNS = `
  j.id AS job_id, j.title, j.company, j.location, j.remote, j.ai_score AS score, j.stage AS job_stage, j.url,
  p.state, p.campaign_id, p.last_error, p.updated_at AS p_updated, p.lane, j.ai_grade AS grade, c.name AS campaign_name,
  a.id AS app_id, a.status AS app_status, a.channel, a.sent_at, COALESCE(a.reason, a.error) AS app_reason, a.updated_at AS a_updated,
  (SELECT m.class FROM inbox_messages m JOIN applications x ON x.id = m.application_id WHERE x.job_id = j.id ORDER BY m.received_at DESC LIMIT 1) AS reply_class,
  EXISTS (SELECT 1 FROM unknown_questions q WHERE q.job_id = j.id AND q.status = 'open') AS open_question,
  (SELECT r.score FROM career_ops_reviews r WHERE r.job_id = j.id) AS deep_score`;

const FROM = `
  FROM jobs j
  LEFT JOIN pipeline p ON p.job_id = j.id
  LEFT JOIN campaigns c ON c.id = p.campaign_id
  LEFT JOIN applications a ON a.id = (SELECT x.id FROM applications x WHERE x.job_id = j.id ORDER BY x.updated_at DESC LIMIT 1)`;

/** Which jobs each view holds. Every view except skipped is a subset of the worked set. */
const WORKED_SET = `(j.id IN (SELECT job_id FROM pipeline WHERE state IN (${list(WORKED)})) OR (p.state IS NULL AND j.id IN (SELECT job_id FROM applications WHERE status <> 'skipped')))`;
const VIEW_WHERE: Record<'all' | 'auto' | 'hand' | 'needs' | 'sent' | 'skipped', string> = {
  all: WORKED_SET,
  // Jobs picked before lanes existed have no lane and applied themselves.
  auto: `${WORKED_SET} AND p.state IS NOT NULL AND COALESCE(p.lane, 'auto') = 'auto'`,
  hand: `${WORKED_SET} AND p.lane = 'hand'`,
  needs: `${WORKED_SET} AND (p.state = 'needs_you' OR ((p.state IS NULL OR p.state NOT IN (${list(CAMPAIGN_HOLDS)})) AND a.status IN ('draft', 'needs_you')))`,
  sent: `${WORKED_SET} AND (p.state = 'submitted' OR a.status = 'sent')`,
  skipped: `(p.state = 'skipped' OR (p.state IS NULL AND a.status = 'skipped'))`,
};

const Query = z.object({
  view: z.enum(['all', 'auto', 'hand', 'needs', 'sent', 'skipped']).default('all'),
  q: z.string().max(120).optional(),
  campaignId: z.string().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});

interface Row {
  job_id: string;
  title: string;
  company: string;
  location: string | null;
  remote: number;
  score: number | null;
  job_stage: string;
  url: string;
  state: string | null;
  campaign_id: string | null;
  last_error: string | null;
  p_updated: string | null;
  lane: string | null;
  grade: string | null;
  campaign_name: string | null;
  app_id: string | null;
  app_status: string | null;
  channel: string | null;
  sent_at: string | null;
  app_reason: string | null;
  a_updated: string | null;
  reply_class: string | null;
  open_question: number;
  deep_score: number | null;
}

export function applicationsTable(input: z.infer<typeof Query>) {
  const filters: string[] = [];
  const params: string[] = [];
  if (input.q?.trim()) {
    const like = `%${input.q.trim().replace(/[%_]/g, '')}%`;
    filters.push('(j.title LIKE ? OR j.company LIKE ?)');
    params.push(like, like);
  }
  if (input.campaignId) {
    if (input.campaignId === 'none') filters.push('p.campaign_id IS NULL');
    else {
      filters.push('p.campaign_id = ?');
      params.push(input.campaignId);
    }
  }
  const extra = filters.length ? ` AND ${filters.join(' AND ')}` : '';
  const count = (v: keyof typeof VIEW_WHERE) => get<{ n: number }>(`SELECT COUNT(*) AS n ${FROM} WHERE ${VIEW_WHERE[v]}${extra}`, ...params)?.n ?? 0;

  const rows = all<Row>(
    `SELECT ${COLUMNS} ${FROM} WHERE ${VIEW_WHERE[input.view]}${extra}
      ORDER BY MAX(COALESCE(a.updated_at, ''), COALESCE(p.updated_at, '')) DESC LIMIT ? OFFSET ?`,
    ...params,
    String(input.limit),
    String(input.offset),
  );

  // For the skipped view, the reason the job was set aside (the pipeline's own words when it kept them).
  const skipReason = (r: Row) =>
    r.app_status === 'skipped' && r.app_reason
      ? r.app_reason
      : (r.last_error ?? get<{ reason: string | null }>("SELECT reason FROM pipeline_log WHERE job_id = ? AND to_state = 'skipped' ORDER BY id DESC LIMIT 1", r.job_id)?.reason ?? null);

  return {
    counts: { all: count('all'), auto: count('auto'), hand: count('hand'), needs: count('needs'), sent: count('sent'), skipped: count('skipped') },
    rows: rows.map((r) => ({
      jobId: r.job_id,
      title: r.title,
      company: r.company,
      location: r.location ?? '',
      remote: !!r.remote,
      score: r.score,
      url: r.url,
      jobStage: r.job_stage,
      state: r.state,
      campaignId: r.campaign_id,
      campaignName: r.campaign_name,
      lastError: r.last_error,
      application: r.app_id ? { id: r.app_id, status: r.app_status!, channel: r.channel, sentAt: r.sent_at, reason: r.app_reason } : null,
      replyClass: r.reply_class,
      openQuestion: !!r.open_question,
      updatedAt: [r.a_updated, r.p_updated].filter(Boolean).sort().pop() ?? null,
      skipReason: input.view === 'skipped' ? skipReason(r) : null,
      lane: r.state ? ((r.lane === 'hand' ? 'hand' : 'auto') as 'auto' | 'hand') : null,
      grade: r.grade,
      /** career-ops's own score out of 5, when it reviewed the job (works with career-ops). */
      deepScore: r.deep_score,
      deadline: r.lane === 'hand' && r.state && !['submitted', 'skipped'].includes(r.state) ? handDeadline(r.job_id) : null,
    })),
  };
}

export async function applicationTableRoutes(app: FastifyInstance) {
  app.get('/api/applications/table', async (req) => applicationsTable(body(Query, req.query)));
}

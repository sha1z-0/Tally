import { get, now as nowIso, run } from '../db.ts';
import { AppError } from '../errors.ts';
import { emit } from '../services/bus.ts';
import type { ByHandFrom, CampaignConfig, Lane } from '../contracts/campaign.ts';
import type { Grade } from '../match/scoring.ts';
import { loadPacket, recordStep } from './journal.ts';
import { pipelineState, transition } from './pipeline.ts';
import { applyTarget, hasApplyEmail, unreachableLink } from '../match/reach.ts';

/**
 * Lanes by grade (Part B). The best-graded jobs go to the owner "by hand": written in quality mode, the form filled in
 * the owner's browser and never submitted by the app. Everything else "applies itself", as before. A campaign with
 * `byHandFrom: 'off'` (every campaign saved before lanes existed) never puts a job in the by-hand lane.
 */

const RANK: Record<Grade, number> = { S: 5, A: 4, B: 3, C: 2, D: 1, F: 0 };
const FROM_RANK: Record<Exclude<ByHandFrom, 'off'>, number> = { S: 5, A: 4, B: 3 };

/** Is a job of this grade done by hand in this campaign? */
export function inHandLane(grade: Grade | null | undefined, cfg: Pick<CampaignConfig, 'byHandFrom'>): boolean {
  const from = cfg.byHandFrom ?? 'off';
  if (from === 'off' || !grade || !(grade in RANK)) return false;
  return RANK[grade] >= FROM_RANK[from];
}

export const laneForGrade = (grade: Grade | null | undefined, cfg: Pick<CampaignConfig, 'byHandFrom'>): Lane => (inHandLane(grade, cfg) ? 'hand' : 'auto');

/** The lane a job is in now. Jobs picked before lanes existed have none, and behave as 'auto'. */
export function laneOf(jobId: string): Lane {
  return get<{ lane: string | null }>('SELECT lane FROM pipeline WHERE job_id = ?', jobId)?.lane === 'hand' ? 'hand' : 'auto';
}

/** Put a job in a lane. `at` restarts the by-hand clock; the owner's switch keeps a note in the job's journal. */
export function setLane(jobId: string, lane: Lane, opts: { by: 'pick' | 'owner' | 'clock'; campaignId?: string | null; at?: string } = { by: 'pick' }) {
  const at = opts.at ?? nowIso();
  run('UPDATE pipeline SET lane = ?, lane_at = ? WHERE job_id = ?', lane, at, jobId);
  recordStep(Date.parse(at), { campaignId: opts.campaignId ?? pipelineState(jobId)?.campaignId ?? null, jobId, step: 'lane', status: lane, detail: { by: opts.by } });
}

interface JobLinks {
  url: string;
  apply_url_canonical: string | null;
  apply_email: string | null;
}

/** Why the bot cannot apply to this job by any route (so only the owner can); null when a form or email may work. */
export function botCannotReach(jobId: string): string | null {
  const j = get<JobLinks>('SELECT url, apply_url_canonical, apply_email FROM jobs WHERE id = ?', jobId);
  if (!j) return 'The job no longer exists.';
  if (hasApplyEmail(j.apply_email)) return null;
  return unreachableLink(applyTarget(j.url, j.apply_url_canonical));
}

/** States the owner can still move a job between lanes in. Later than these it has gone out or been set aside. */
const SWITCHABLE = new Set(['scored', 'selected', 'writing', 'written', 'rehearsed', 'failed', 'needs_you']);

/**
 * The owner's one-click lane switch. "I'll do this one" moves a job to the by-hand lane wherever it is in the queue.
 * "Let it apply itself" moves it back; a job already waiting for the owner goes back to the bot's queue, unless the bot
 * cannot reach the site, in which case the switch is refused with the reason.
 */
export function switchLane(jobId: string, lane: Lane): { lane: Lane; state: string } {
  const row = pipelineState(jobId);
  if (!row) throw new AppError(404, 'NOT_FOUND', 'This job is not in a campaign.');
  if (!SWITCHABLE.has(row.state)) throw new AppError(409, 'LANE_LOCKED', `This job is ${row.state === 'submitted' ? 'already sent' : 'set aside'}; its lane can no longer change.`);
  if (lane === 'auto') {
    const why = botCannotReach(jobId);
    if (why) throw new AppError(409, 'UNREACHABLE', `The app cannot apply to this one itself. ${why}`);
  }
  if ((row.lane ?? 'auto') === lane) return { lane, state: row.state };
  setLane(jobId, lane, { by: 'owner', campaignId: row.campaignId });
  let state = row.state;
  // Waiting for the owner only because it was by hand: hand it back to the bot's queue.
  if (lane === 'auto' && row.state === 'needs_you' && handReady(jobId)) {
    state = transition(jobId, loadPacket(jobId) ? 'written' : 'selected', { reason: 'You let it apply itself' }).state;
  }
  emit({ type: 'jobs-changed' });
  return { lane, state };
}

/** Was this job's last move into needs_you the by-hand lane's own stop (not a CAPTCHA or a question)? */
export function handReady(jobId: string): boolean {
  const r = get<{ reason: string | null }>("SELECT reason FROM pipeline_log WHERE job_id = ? AND to_state = 'needs_you' ORDER BY id DESC LIMIT 1", jobId);
  return !!r?.reason && r.reason.startsWith(READY_PREFIX);
}

/** Every by-hand stop's reason starts with this, so the queue and the lane switch can tell them from other holds. */
export const READY_PREFIX = 'Ready for you:';

/**
 * When a by-hand job's clock runs out: the moment it entered the lane plus the campaign's byHandHours. Null when the job
 * is not by hand, has no campaign, or the campaign's clock is off (0 hours).
 */
export function handDeadline(jobId: string): string | null {
  const r = get<{ lane: string | null; lane_at: string | null; config: string | null }>(
    'SELECT p.lane, p.lane_at, c.config FROM pipeline p LEFT JOIN campaigns c ON c.id = p.campaign_id WHERE p.job_id = ?',
    jobId,
  );
  if (!r || r.lane !== 'hand' || !r.lane_at || !r.config) return null;
  let hours = 48;
  try {
    const h = (JSON.parse(r.config) as { byHandHours?: number }).byHandHours;
    if (typeof h === 'number') hours = h;
  } catch {
    /* keep the default */
  }
  if (hours <= 0) return null;
  return new Date(Date.parse(r.lane_at) + hours * 3_600_000).toISOString();
}

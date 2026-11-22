import { all, getSetting, run, setSetting } from '../db.ts';
import type { NotifyPayload } from '../notify/index.ts';
import { notifySettings } from '../notify/settings.ts';
import { emit } from '../services/bus.ts';
import { activeClaim } from './claims.ts';
import { loadPacket, recordStep } from './journal.ts';
import { botCannotReach, handReady, setLane } from './lanes.ts';
import { transition } from './pipeline.ts';

/**
 * Part B3: the by-hand lane's 48-hour clock and its "ready for you" alert.
 *
 * The clock: a by-hand job the owner has not acted on within the campaign's byHandHours of being picked falls back. If
 * the bot can reach its form it moves to the auto lane and applies itself; if not, it is set aside with the reason.
 * The alert: when by-hand jobs are ready, one message on the owner's channels, at most once every few hours.
 */

const HOUR = 3_600_000;

/** States the clock may move a job out of. Writing and filling are left alone: the worker holds them. */
const WAITING = ['selected', 'written', 'failed', 'rehearsed', 'needs_you'];

interface Row {
  job_id: string;
  state: string;
  lane_at: string | null;
  campaign_id: string;
  config: string;
  title: string;
  company: string;
}

export interface ClockResult {
  /** Moved to the auto lane: the bot will apply. */
  fellBack: string[];
  /** Set aside: the bot cannot reach the site and the owner did not get to it. */
  setAside: string[];
}

export function expireHandJobs(nowMs: number): ClockResult {
  const out: ClockResult = { fellBack: [], setAside: [] };
  const rows = all<Row>(
    `SELECT p.job_id, p.state, p.lane_at, p.campaign_id, c.config, j.title, j.company
       FROM pipeline p JOIN campaigns c ON c.id = p.campaign_id JOIN jobs j ON j.id = p.job_id
      WHERE p.lane = 'hand' AND p.state IN (${WAITING.map(() => '?').join(',')}) AND c.status IN ('active', 'paused')`,
    ...WAITING,
  );
  for (const r of rows) {
    let hours = 48;
    try {
      const h = (JSON.parse(r.config) as { byHandHours?: number }).byHandHours;
      if (typeof h === 'number') hours = h;
    } catch {
      /* keep the default */
    }
    if (hours <= 0 || !r.lane_at || Date.parse(r.lane_at) + hours * HOUR > nowMs) continue;
    if (activeClaim(r.job_id)) continue;
    // Waiting for the owner for another reason (a submit that may have gone out, a CAPTCHA): not the clock's to move.
    if (r.state === 'needs_you' && !handReady(r.job_id)) continue;
    const why = botCannotReach(r.job_id);
    const at = new Date(nowMs).toISOString();
    if (!why) {
      setLane(r.job_id, 'auto', { by: 'clock', campaignId: r.campaign_id, at });
      if (r.state === 'needs_you' || r.state === 'rehearsed') {
        // A letter kept only for the owner (style notes) is written again under the auto lane's gates.
        const packet = loadPacket(r.job_id);
        transition(r.job_id, packet && packet.quality.lint.pass ? 'written' : 'selected', { reason: `Not done by hand within ${hours} hours: it applies itself` });
      }
      out.fellBack.push(r.job_id);
      continue;
    }
    const reason = `Not done by hand in time (${hours} hours). ${why}`;
    transition(r.job_id, 'skipped', { campaignId: r.campaign_id, reason: reason.slice(0, 500) });
    run(
      "UPDATE applications SET status = 'skipped', reason = ?, updated_at = ? WHERE job_id = ? AND status IN ('draft', 'needs_you')",
      reason.slice(0, 500),
      at,
      r.job_id,
    );
    recordStep(nowMs, { campaignId: r.campaign_id, jobId: r.job_id, step: 'skip', status: 'hand_timeout', detail: { hours } });
    out.setAside.push(r.job_id);
  }
  if (out.fellBack.length || out.setAside.length) emit({ type: 'jobs-changed' });
  return out;
}

/** About how long each by-hand job takes the owner, in minutes. */
const MINUTES = { form: 3, email: 3, paste: 6 } as const;

interface ReadyRow {
  job_id: string;
  title: string;
  company: string;
  grade: string | null;
  how: string | null;
}

/** The jobs ready for the owner now: by hand, stopped at the lane's own "Ready for you". */
export function readyJobs(): ReadyRow[] {
  return all<ReadyRow>(
    `SELECT p.job_id, j.title, j.company, j.ai_grade AS grade,
            (SELECT s.status FROM campaign_steps s WHERE s.job_id = p.job_id AND s.step = 'ready' ORDER BY s.id DESC LIMIT 1) AS how
       FROM pipeline p JOIN jobs j ON j.id = p.job_id
      WHERE p.lane = 'hand' AND p.state = 'needs_you'
      ORDER BY p.updated_at ASC`,
  ).filter((r) => handReady(r.job_id));
}

interface AlertMemo {
  at: string | null;
  /** Jobs already announced, so a job is announced once. */
  jobs: string[];
}

/** The message for a set of ready jobs. */
export function readyMessage(jobs: ReadyRow[]): NotifyPayload {
  const grades = [...new Set(jobs.map((j) => j.grade).filter(Boolean) as string[])].sort();
  const graded = grades.length ? `${grades.join(' and ')}-grade ` : '';
  const n = jobs.length;
  const minutes = jobs.reduce((t, j) => t + (MINUTES[(j.how ?? 'paste') as keyof typeof MINUTES] ?? MINUTES.paste), 0);
  const how = (h: string | null) => (h === 'form' ? 'form filled, press Submit' : h === 'email' ? 'letter ready to send' : 'ready to paste');
  const lines = jobs.slice(0, 5).map((j) => `• ${j.company}, ${j.title} (${how(j.how)})`);
  if (n > 5) lines.push(`• and ${n - 5} more`);
  return {
    title: `${n} ${graded}job${n === 1 ? ' is' : 's are'} ready for you`,
    body: `${lines.join('\n')}\nAbout ${Math.max(5, Math.round(minutes / 5) * 5)} minutes in all. Open Today to finish them.`,
  };
}

/**
 * Send one "ready for you" message when there are by-hand jobs not yet announced, at most once every few hours.
 * Returns how many jobs it announced (0 when nothing went out).
 */
export async function readyAlert(nowMs: number, notify: (kind: 'ready', p: NotifyPayload) => Promise<unknown>): Promise<number> {
  const s = notifySettings().ready;
  if (!s.enabled) return 0;
  const memo = getSetting<AlertMemo>('lanes.readyAlert', { at: null, jobs: [] });
  const ready = readyJobs();
  const fresh = ready.filter((r) => !memo.jobs.includes(r.job_id));
  if (!fresh.length) return 0;
  if (memo.at && nowMs - Date.parse(memo.at) < s.everyHours * HOUR) return 0;
  await notify('ready', readyMessage(fresh));
  // Keep the memo small: only jobs still waiting can be announced again.
  const still = new Set(ready.map((r) => r.job_id));
  setSetting('lanes.readyAlert', { at: new Date(nowMs).toISOString(), jobs: [...memo.jobs.filter((id) => still.has(id)), ...fresh.map((r) => r.job_id)] });
  return fresh.length;
}


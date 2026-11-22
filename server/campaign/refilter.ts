import { all, now as nowIso, run } from '../db.ts';
import type { CampaignConfig } from '../contracts/campaign.ts';
import { buildFilterContext, hardFilter, type FilterCode } from '../match/filters.ts';
import { loadJobs } from '../match/jobs.ts';
import { loadMatchProfile } from '../match/profile.ts';
import { matchSettings } from '../match/settings.ts';
import { activeClaim } from './claims.ts';
import { transition } from './pipeline.ts';
import { inHandLane } from './lanes.ts';
import type { Grade } from '../match/scoring.ts';
import './schema.ts';

/**
 * The owner changed what a campaign is looking for (roles, fields, places,
 * remote-only, stretch, minimum score…). Jobs the old settings set aside get
 * another look, and jobs picked under the old settings that the new ones rule
 * out are dropped before anything is written or sent for them.
 *
 * Never re-opened: scams and ghost listings, true blockers Claude found,
 * company cooldowns, jobs already applied to, jobs the owner dismissed.
 */

/** Settings that change which jobs a campaign wants. */
const FILTER_FIELDS = ['roles', 'categories', 'locations', 'remoteOnly', 'stretchLevel', 'minScore', 'maxAgeDays', 'byHandFrom'] as const;

/** Skips that came from the campaign's own settings, so new settings may undo them. */
// 'unreachable' too: switching lanes on (or lowering the by-hand cut-off) gives jobs the bot can't reach a score.
const REOPEN_CODES = new Set<FilterCode>(['category', 'location', 'remote_only', 'remote_region', 'stale', 'weak_match', 'unreachable']);

export function filtersChanged(before: CampaignConfig, after: CampaignConfig): boolean {
  return FILTER_FIELDS.some((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
}

interface Row {
  job_id: string;
  state: string;
  match: string | null;
}

function skipCause(match: string | null): { code: FilterCode | null; belowMinimum: boolean; grade: Grade | null } {
  try {
    const m = JSON.parse(match ?? 'null') as { reason?: string; grade?: Grade; explain?: { filter?: { code?: FilterCode } } } | null;
    return { code: m?.explain?.filter?.code ?? null, belowMinimum: /below the campaign minimum/.test(m?.reason ?? ''), grade: m?.grade ?? null };
  } catch {
    return { code: null, belowMinimum: false, grade: null };
  }
}

/** Settings the owner can narrow while a written application waits to go out. */
const GATE_CODES = new Set<FilterCode>(['category', 'location', 'remote_only', 'remote_region', 'language', 'salary', 'legitimacy']);

/** Why the campaign's current settings rule this job out, or null when it still fits. */
export function ruledOutNow(jobId: string, cfg: CampaignConfig): string | null {
  const profile = loadMatchProfile();
  const [j] = loadJobs([jobId]);
  if (!profile || !j) return null;
  const v = hardFilter(j, buildFilterContext(cfg, profile, nowIso(), matchSettings().legitimacyFloor));
  return !v.pass && v.code && GATE_CODES.has(v.code) ? (v.reason ?? v.code) : null;
}

/** A new CV or edited profile changes every score: running and paused campaigns sort their jobs again. */
export function refilterAfterProfileChange(): RefilterResult {
  const total: RefilterResult = { reopened: 0, dropped: 0, rechecked: 0 };
  const open = all<{ id: string; config: string }>("SELECT id, config FROM campaigns WHERE status IN ('active', 'paused')");
  for (const c of open) {
    const r = refilterCampaign(c.id, JSON.parse(c.config) as CampaignConfig);
    total.reopened += r.reopened;
    total.dropped += r.dropped;
    total.rechecked += r.rechecked;
  }
  return total;
}

export interface RefilterResult {
  reopened: number;
  dropped: number;
  rechecked: number;
}

export function refilterCampaign(campaignId: string, cfg: CampaignConfig, before?: CampaignConfig): RefilterResult {
  const out: RefilterResult = { reopened: 0, dropped: 0, rechecked: 0 };
  // Only the by-hand cut-off moved: nothing picked needs re-scoring (the lane is set at the pick), and of the jobs set
  // aside only two kinds can gain: ones the bot could not reach, and ones below the minimum that now grade by hand.
  if (before && FILTER_FIELDS.every((k) => k === 'byHandFrom' || JSON.stringify(before[k]) === JSON.stringify(cfg[k]))) {
    return reopenForLanes(campaignId, cfg);
  }
  const rows = all<Row>(
    `SELECT p.job_id, p.state, j.match FROM pipeline p JOIN jobs j ON j.id = p.job_id
      WHERE p.campaign_id = ? AND p.state IN ('skipped', 'scored', 'selected')`,
    campaignId,
  );
  const reason = 'Campaign settings changed: checking again';

  // Picked or scored under the old settings: drop what the new hard filters rule out, re-score the rest.
  const live = rows.filter((r) => r.state !== 'skipped' && !activeClaim(r.job_id));
  const profile = loadMatchProfile();
  if (profile && live.length) {
    const fctx = buildFilterContext(cfg, profile, nowIso(), matchSettings().legitimacyFloor);
    const byId = new Map(loadJobs(live.map((r) => r.job_id)).map((j) => [j.id, j]));
    for (const r of live) {
      const j = byId.get(r.job_id);
      if (!j) continue;
      const v = hardFilter(j, fctx);
      if (!v.pass) {
        transition(r.job_id, 'skipped', { campaignId, reason: `filter: ${v.reason}` });
        out.dropped++;
      } else {
        // Stretch level and minimum score decide the pick, so the matcher scores it again.
        transition(r.job_id, 'skipped', { campaignId, reason });
        transition(r.job_id, 'found', { campaignId, reason });
        out.rechecked++;
      }
    }
  }

  // Set aside by the old settings: back to the matcher. A hard-filter skip is checked against the new settings first
  // (free, in process), so a change that cannot help it (a lower minimum score for a stale posting) reopens nothing.
  const skipped = rows.filter((r) => r.state === 'skipped').map((r) => ({ ...r, cause: skipCause(r.match) }));
  const refilterable = skipped.filter((r) => r.cause.code && REOPEN_CODES.has(r.cause.code) && r.cause.code !== 'weak_match');
  const stillOut = new Set<string>();
  if (profile && refilterable.length) {
    const fctx = buildFilterContext(cfg, profile, nowIso(), matchSettings().legitimacyFloor);
    for (const j of loadJobs(refilterable.map((r) => r.job_id))) if (!hardFilter(j, fctx).pass) stillOut.add(j.id);
  }
  for (const r of skipped) {
    if (!r.cause.belowMinimum && !(r.cause.code && REOPEN_CODES.has(r.cause.code))) continue;
    if (stillOut.has(r.job_id)) continue;
    transition(r.job_id, 'found', { campaignId, reason });
    out.reopened++;
  }
  return out;
}

function reopenForLanes(campaignId: string, cfg: CampaignConfig): RefilterResult {
  const out: RefilterResult = { reopened: 0, dropped: 0, rechecked: 0 };
  const rows = all<Row>("SELECT p.job_id, p.state, j.match FROM pipeline p JOIN jobs j ON j.id = p.job_id WHERE p.campaign_id = ? AND p.state = 'skipped'", campaignId);
  const profile = loadMatchProfile();
  const candidates = rows
    .map((r) => ({ ...r, cause: skipCause(r.match) }))
    .filter((r) => r.cause.code === 'unreachable' || (r.cause.belowMinimum && inHandLane(r.cause.grade, cfg)));
  if (!profile || !candidates.length) return out;
  const fctx = buildFilterContext(cfg, profile, nowIso(), matchSettings().legitimacyFloor);
  const fits = new Set(loadJobs(candidates.map((r) => r.job_id)).filter((j) => hardFilter(j, fctx).pass).map((j) => j.id));
  for (const r of candidates) {
    if (!fits.has(r.job_id)) continue;
    transition(r.job_id, 'found', { campaignId, reason: 'By-hand lane changed: checking again' });
    out.reopened++;
  }
  return out;
}

/** Skips that only mean "not what that campaign is looking for": another campaign may want the job. */
const HANDOVER_CODES: FilterCode[] = ['category', 'location', 'remote_only', 'remote_region', 'stale'];

/**
 * A job sits in one campaign's pipeline, and the first campaign to sort it keeps it. When that campaign set it aside
 * only for its own settings (a game job in a web campaign, an on-site job in a remote-only one, too old for it), the
 * other campaigns get a look: the free filters run in process and a job that fits moves here as found. Each job is
 * looked at once per campaign, so nothing passes back and forth. Returns how many jobs moved.
 */
export function handOverSkipped(campaignId: string, cfg: CampaignConfig, limit = 400): number {
  const profile = loadMatchProfile();
  if (!profile) return 0;
  const since = new Date(Date.now() - cfg.maxAgeDays * 86_400_000).toISOString();
  const cats = cfg.categories;
  const rows = all<{ job_id: string; code: string }>(
    `SELECT p.job_id, json_extract(j.match, '$.explain.filter.code') AS code
       FROM pipeline p JOIN jobs j ON j.id = p.job_id
      WHERE p.state = 'skipped' AND p.campaign_id IS NOT ?
        AND json_extract(j.match, '$.explain.filter.code') IN (${HANDOVER_CODES.map(() => '?').join(', ')})
        AND COALESCE(j.posted_at, j.found_at) >= ?
        ${cats.length ? `AND j.category IN (${cats.map(() => '?').join(', ')})` : ''}
        ${cfg.remoteOnly ? "AND (j.remote = 1 OR lower(COALESCE(j.location, '')) LIKE '%remote%' OR lower(COALESCE(j.location, '')) LIKE '%anywhere%')" : ''}
        AND NOT EXISTS (SELECT 1 FROM campaign_handover_checks h WHERE h.campaign_id = ? AND h.job_id = p.job_id)
      ORDER BY COALESCE(j.posted_at, j.found_at) DESC
      LIMIT ?`,
    campaignId,
    ...HANDOVER_CODES,
    since,
    ...cats,
    campaignId,
    limit,
  );
  if (!rows.length) return 0;
  const fctx = buildFilterContext(cfg, profile, nowIso(), matchSettings().legitimacyFloor);
  const codeOf = new Map(rows.map((r) => [r.job_id, r.code]));
  const at = nowIso();
  let moved = 0;
  for (const j of loadJobs(rows.map((r) => r.job_id))) {
    run('INSERT OR IGNORE INTO campaign_handover_checks (campaign_id, job_id, checked_at) VALUES (?, ?, ?)', campaignId, j.id, at);
    if (activeClaim(j.id) || !hardFilter(j, fctx).pass) continue;
    transition(j.id, 'found', { campaignId, reason: `Handed over: another campaign set it aside (${codeOf.get(j.id)}), and it fits this one` });
    moved++;
  }
  return moved;
}

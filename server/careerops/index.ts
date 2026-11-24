import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod/v4';
import { all, get, getSetting, now, run, setSetting } from '../db.ts';
import { AppError } from '../errors.ts';
import { emit } from '../services/bus.ts';
import { detectAts } from '../scout/detect.ts';
import { findByName, upsertCompany } from '../scout/registry.ts';
import { afterImport } from './apply.ts';
import { dataRoot, LANE_INBOX, listReports, normUrl, parsePortals, parseReport, readInbox, TESTED_WITH, writeLaneInbox, type LaneItem, type ParsedReport } from './files.ts';

/**
 * Works with career-ops (Part C): a second source of jobs, and a deep reviewer for by-hand jobs. Off by default; with
 * it off, nothing here runs and the interface hides it. This app scores every job itself and writes every CV and letter
 * itself; career-ops's score is shown beside the app's, never in place of it. Everything stays on this computer.
 */

export const CareerOpsSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  /** The career-ops install folder (where its package.json is). */
  folder: z.string().max(500).default(''),
  /** A separate data folder, when career-ops keeps its data outside the install. Empty: worked out from the folder. */
  dataFolder: z.string().max(500).default(''),
  /** The owner's AI command-line tool that runs career-ops. */
  cli: z.string().max(200).default('claude'),
  /** Most reviews started in one day (each spends tokens on the owner's own account). */
  dailyReviews: z.number().int().min(0).max(100).default(5),
});
export type CareerOpsSettings = z.infer<typeof CareerOpsSettingsSchema>;

export function careerOpsSettings(): CareerOpsSettings {
  const p = CareerOpsSettingsSchema.safeParse(getSetting('careerops', {}));
  return p.success ? p.data : CareerOpsSettingsSchema.parse({});
}

export function saveCareerOpsSettings(patch: Partial<CareerOpsSettings>): CareerOpsSettings {
  const next = CareerOpsSettingsSchema.parse({ ...careerOpsSettings(), ...patch });
  setSetting('careerops', next);
  return next;
}

export const careerOpsOn = () => {
  const s = careerOpsSettings();
  return s.enabled && !!s.folder;
};

// The career_ops_reviews table is created in db.ts (the Applications table reads it).

// ── Check ────────────────────────────────────────────────────────────────────

export interface CareerOpsCheck {
  ok: boolean;
  folder: string;
  dataFolder: string | null;
  version: string | null;
  testedWith: string;
  inbox: { path: string; pending: number } | null;
  portals: { path: string; companies: number } | null;
  reports: number;
  hasCv: boolean;
  hasProfile: boolean;
  cli: { name: string; found: boolean };
  problems: string[];
}

/** Is the owner's command-line tool on the PATH? */
export function cliFound(name: string): boolean {
  if (!/^[\w.-]+$/.test(name)) return false;
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
  return r.status === 0 && !!r.stdout.trim();
}

export function checkCareerOps(s: CareerOpsSettings = careerOpsSettings(), probeCli: (n: string) => boolean = cliFound): CareerOpsCheck {
  const problems: string[] = [];
  const folder = s.folder.trim();
  const out: CareerOpsCheck = { ok: false, folder, dataFolder: null, version: null, testedWith: TESTED_WITH, inbox: null, portals: null, reports: 0, hasCv: false, hasProfile: false, cli: { name: s.cli, found: false }, problems };
  if (!folder) {
    problems.push('Choose the folder career-ops is installed in.');
    return out;
  }
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) {
    problems.push('That folder does not exist.');
    return out;
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')) as { name?: string; version?: string };
    if (pkg.name !== 'career-ops') problems.push(`The package.json there is "${pkg.name ?? 'unnamed'}", not career-ops.`);
    out.version = pkg.version ?? null;
  } catch {
    problems.push('No package.json in that folder: it does not look like a career-ops install.');
  }
  const root = dataRoot(folder, s.dataFolder);
  out.dataFolder = root;
  const inbox = path.join(root, 'data', 'pipeline.md');
  if (fs.existsSync(inbox)) out.inbox = { path: inbox, pending: readInbox(inbox).length };
  const portals = path.join(root, 'portals.yml');
  if (fs.existsSync(portals)) out.portals = { path: portals, companies: parsePortals(fs.readFileSync(portals, 'utf8')).filter((c) => c.enabled).length };
  out.reports = listReports(root).length;
  out.hasCv = fs.existsSync(path.join(root, 'cv.md'));
  out.hasProfile = fs.existsSync(path.join(root, 'config', 'profile.yml'));
  out.cli.found = probeCli(s.cli);
  if (!out.cli.found) problems.push(`The "${s.cli}" command was not found, so reviews cannot be started from here. You can still run career-ops yourself; its reports are read either way.`);
  if (out.version && out.version.split('.')[0] !== TESTED_WITH.split('.')[0]) problems.push(`Version ${out.version} is a different major release from the one this was tested with (${TESTED_WITH}); its files may have changed.`);
  out.ok = !!out.version && !problems.some((p) => /does not exist|not career-ops|No package.json/.test(p));
  return out;
}

const requireOn = () => {
  const s = careerOpsSettings();
  if (!s.enabled || !s.folder) throw new AppError(409, 'CAREER_OPS_OFF', 'Switch the career-ops integration on and choose its folder first (Settings, Integrations).');
  return s;
};

// ── The company list ─────────────────────────────────────────────────────────

/** Bring career-ops's tracked companies into this app's company registry, skipping ones already there. */
export function importCompanies(): { added: number; skipped: number; disabled: number; total: number } {
  const s = requireOn();
  const file = path.join(dataRoot(s.folder, s.dataFolder), 'portals.yml');
  if (!fs.existsSync(file)) throw new AppError(404, 'NO_PORTALS', 'career-ops has no portals.yml yet (it is made when you copy its template).');
  const list = parsePortals(fs.readFileSync(file, 'utf8'));
  let added = 0;
  let skipped = 0;
  let disabled = 0;
  for (const c of list) {
    if (!c.enabled) {
      disabled++;
      continue;
    }
    const hit = detectAts(c.careersUrl);
    if (!hit?.token && findByName(c.name)) {
      skipped++;
      continue;
    }
    const r = upsertCompany({ name: c.name, ats: hit?.token ? hit.ats : null, token: hit?.token ?? null, careersUrl: hit?.boardUrl ?? c.careersUrl, discoveredVia: 'career-ops' });
    if (r.created) added++;
    else skipped++;
  }
  return { added, skipped, disabled, total: list.length };
}

// ── Reviews: export, run, import ─────────────────────────────────────────────

/** Jobs to send for review: by-hand jobs not yet reviewed, plus any the owner asked about. */
export function reviewCandidates(extraJobIds: string[] = []): (LaneItem & { jobId: string })[] {
  const rows = all<{ id: string; url: string; apply_url_canonical: string | null; company: string; title: string }>(
    `SELECT j.id, j.url, j.apply_url_canonical, j.company, j.title FROM jobs j JOIN pipeline p ON p.job_id = j.id
      WHERE p.lane = 'hand' AND p.state NOT IN ('submitted', 'skipped') AND j.id NOT IN (SELECT job_id FROM career_ops_reviews)
      ORDER BY p.updated_at DESC LIMIT 50`,
  );
  for (const id of extraJobIds) {
    if (rows.some((r) => r.id === id)) continue;
    const r = get<{ id: string; url: string; apply_url_canonical: string | null; company: string; title: string }>('SELECT id, url, apply_url_canonical, company, title FROM jobs WHERE id = ?', id);
    if (r) rows.push(r);
  }
  return rows.map((r) => ({ jobId: r.id, url: r.url, company: r.company, title: r.title }));
}

interface RunMemo {
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  jobs: string[];
  output: string;
  /** Review counts by day (YYYY-MM-DD), for the daily limit. */
  perDay: Record<string, number>;
}

const memo = (): RunMemo => getSetting<RunMemo>('careerops.run', { startedAt: null, finishedAt: null, exitCode: null, jobs: [], output: '', perDay: {} });
const today = () => new Date().toISOString().slice(0, 10);

/** career-ops runs started today (reviews and drafted answers share the one daily limit). */
export const usedToday = () => memo().perDay[today()] ?? 0;

/** Count `n` more runs against today's limit. */
export function spendToday(n: number) {
  const m = memo();
  m.perDay = { [today()]: (m.perDay[today()] ?? 0) + n };
  setSetting('careerops.run', m);
}

/** The job ids of the review run going now, if one is. */
export const reviewRunJobs = (): string[] => {
  const m = memo();
  return m.startedAt && !m.finishedAt ? m.jobs : [];
};

/** What a run would do, and what it costs, before anything starts. */
/** `only`: review just the given jobs, not every by-hand job still waiting (one job's button must not spend the day's runs). */
export function reviewPlan(extraJobIds: string[] = [], opts: { only?: boolean } = {}) {
  const s = careerOpsSettings();
  const m = memo();
  const used = m.perDay[today()] ?? 0;
  const left = Math.max(0, s.dailyReviews - used);
  const all = reviewCandidates(extraJobIds);
  const candidates = opts.only ? all.filter((c) => extraJobIds.includes(c.jobId)) : all;
  const take = candidates.slice(0, left);
  return {
    jobs: take,
    waiting: candidates.length - take.length,
    usedToday: used,
    dailyLimit: s.dailyReviews,
    running: !!m.startedAt && !m.finishedAt,
    // career-ops's evaluation mode alone is about 95,000 characters of instructions (roughly 25,000 tokens) per job,
    // before the posting and any web lookups: the floor of what each review costs on the owner's own account.
    estimate: `${take.length} review${take.length === 1 ? '' : 's'}, each at least about 25,000 tokens on your own ${s.cli} account (not this app's budget)`,
  };
}

/** The instruction given to the owner's command-line tool. Evaluation only: this app writes the CV and letter. */
export const REVIEW_PROMPT =
  'Use career-ops to evaluate each pending link in the pipeline inbox named by the CAREER_OPS_PIPELINE environment variable, in evaluation-only mode (oferta). Write the evaluation report for each one. Do not generate a CV, a PDF or a cover letter. Mark each link processed when its report is written.';

export type Spawner = (cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; input: string; onExit: (code: number | null, output: string) => void }) => void;

const realSpawner: Spawner = (cmd, args, opts) => {
  const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, windowsHide: true, shell: process.platform === 'win32' });
  let out = '';
  const keep = (b: Buffer) => {
    out = (out + b.toString()).slice(-4000);
  };
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);
  child.on('error', (e) => opts.onExit(-1, `${out}\n${e.message}`));
  child.on('exit', (code) => opts.onExit(code, out));
  child.stdin?.end(opts.input);
};
let spawner: Spawner = realSpawner;
/** Swap the process starter (tests). */
export const setSpawner = (s: Spawner | null) => void (spawner = s ?? realSpawner);

/** Write the lane inbox and start the owner's tool on it. The owner presses the button; nothing starts on its own. */
export function startReviews(extraJobIds: string[] = [], opts: { only?: boolean } = {}): { started: boolean; jobs: number; inbox: string; message: string } {
  const s = requireOn();
  if (!/^[\w.-]+$/.test(s.cli)) throw new AppError(400, 'BAD_CLI', 'The command name may only hold letters, digits, dots and dashes.');
  const plan = reviewPlan(extraJobIds, opts);
  if (plan.running) throw new AppError(409, 'RUNNING', 'A review run is already going.');
  if (!plan.jobs.length) {
    return { started: false, jobs: 0, inbox: '', message: plan.waiting ? `Today's limit of ${plan.dailyLimit} reviews is used.` : 'Nothing to review: every by-hand job has its review.' };
  }
  const root = dataRoot(s.folder, s.dataFolder);
  const inbox = writeLaneInbox(root, plan.jobs);
  const m = memo();
  m.startedAt = now();
  m.finishedAt = null;
  m.exitCode = null;
  m.output = '';
  m.jobs = plan.jobs.map((j) => j.jobId);
  m.perDay = { [today()]: (m.perDay[today()] ?? 0) + plan.jobs.length };
  setSetting('careerops.run', m);
  spawner(s.cli, ['-p'], {
    cwd: s.folder,
    env: { ...process.env, CAREER_OPS_PIPELINE: LANE_INBOX },
    input: REVIEW_PROMPT,
    onExit: (code, output) => {
      const done = memo();
      done.finishedAt = now();
      done.exitCode = code;
      done.output = output.slice(-2000);
      setSetting('careerops.run', done);
      importReviews();
      emit({ type: 'jobs-changed' });
    },
  });
  return { started: true, jobs: plan.jobs.length, inbox, message: `Started ${plan.jobs.length} review${plan.jobs.length === 1 ? '' : 's'} with ${s.cli}.` };
}

/** Write the lane inbox without starting anything, for the owner to run career-ops on it themselves. */
export function exportForReview(extraJobIds: string[] = []): { path: string; jobs: number } {
  const s = requireOn();
  const jobs = reviewCandidates(extraJobIds);
  return { path: writeLaneInbox(dataRoot(s.folder, s.dataFolder), jobs), jobs: jobs.length };
}

export const runStatus = () => {
  const m = memo();
  return { startedAt: m.startedAt, finishedAt: m.finishedAt, exitCode: m.exitCode, jobs: m.jobs.length, output: m.output, running: !!m.startedAt && !m.finishedAt };
};

/** Find the job a report is about, by its link. */
function jobForReport(r: ParsedReport): string | null {
  if (!r.url) return null;
  const key = normUrl(r.url);
  const tail = key.slice(key.indexOf('/'));
  const rows = all<{ id: string; url: string; apply_url_canonical: string | null }>(
    'SELECT id, url, apply_url_canonical FROM jobs WHERE url LIKE ? OR apply_url_canonical LIKE ? LIMIT 50',
    `%${tail}%`,
    `%${tail}%`,
  );
  return rows.find((j) => normUrl(j.url) === key || (j.apply_url_canonical && normUrl(j.apply_url_canonical) === key))?.id ?? null;
}

/** Read every report and store the ones that match a job here. Returns how many were new or changed. */
export function importReviews(): { matched: number; unmatched: number; read: number } {
  const s = careerOpsSettings();
  if (!s.folder) return { matched: 0, unmatched: 0, read: 0 };
  const root = dataRoot(s.folder, s.dataFolder);
  let version: string | null = null;
  try {
    version = (JSON.parse(fs.readFileSync(path.join(s.folder, 'package.json'), 'utf8')) as { version?: string }).version ?? null;
  } catch {
    version = null;
  }
  let matched = 0;
  let unmatched = 0;
  const files = listReports(root);
  for (const file of files) {
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const r = parseReport(text, file);
    const jobId = jobForReport(r);
    if (!jobId) {
      unmatched++;
      continue;
    }
    const cur = get<{ report_path: string }>('SELECT report_path FROM career_ops_reviews WHERE job_id = ?', jobId);
    // A newer report for the same job (a later number) replaces an older one; files are read newest first.
    if (cur && cur.report_path !== file && path.basename(cur.report_path) > path.basename(file)) continue;
    run(
      `INSERT INTO career_ops_reviews (job_id, score, legitimacy, decision, archetype, summary, contact_note, report_path, version, reviewed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(job_id) DO UPDATE SET score = excluded.score, legitimacy = excluded.legitimacy, decision = excluded.decision, archetype = excluded.archetype,
         summary = excluded.summary, contact_note = excluded.contact_note, report_path = excluded.report_path, version = excluded.version, reviewed_at = excluded.reviewed_at`,
      jobId,
      r.score,
      r.legitimacy,
      r.decision,
      r.archetype,
      r.summary,
      r.contactNote,
      file,
      version,
      r.date ?? now(),
    );
    matched++;
  }
  // The same read also notices career-ops's tracker saying Applied, and starts answer drafts that waited for a review.
  afterImport();
  return { matched, unmatched, read: files.length };
}

export interface DeepReview {
  jobId: string;
  score: number | null;
  legitimacy: string | null;
  decision: string | null;
  archetype: string | null;
  summary: string | null;
  contactNote: string | null;
  reportPath: string;
  version: string | null;
  reviewedAt: string;
}

export function deepReview(jobId: string): DeepReview | null {
  const r = get<{ job_id: string; score: number | null; legitimacy: string | null; decision: string | null; archetype: string | null; summary: string | null; contact_note: string | null; report_path: string; version: string | null; reviewed_at: string }>(
    'SELECT * FROM career_ops_reviews WHERE job_id = ?',
    jobId,
  );
  return r
    ? { jobId: r.job_id, score: r.score, legitimacy: r.legitimacy, decision: r.decision, archetype: r.archetype, summary: r.summary, contactNote: r.contact_note, reportPath: r.report_path, version: r.version, reviewedAt: r.reviewed_at }
    : null;
}

/** The full report's text, only from inside the career-ops data folder. */
export function reportText(jobId: string): string {
  const r = deepReview(jobId);
  const s = careerOpsSettings();
  if (!r || !s.folder) throw new AppError(404, 'NOT_FOUND', 'No career-ops report for this job.');
  const root = path.resolve(dataRoot(s.folder, s.dataFolder));
  const file = path.resolve(r.reportPath);
  if (!file.startsWith(root + path.sep)) throw new AppError(403, 'OUTSIDE', 'That report is outside the career-ops folder.');
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    throw new AppError(404, 'GONE', 'The report file is no longer there.');
  }
}

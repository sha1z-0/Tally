import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { all, db, get, logEvent, now, run } from '../db.ts';
import { AppError } from '../errors.ts';
import { emit } from '../services/bus.ts';
import { detectAts } from '../scout/detect.ts';
import { canTransition, pipelineState, transition } from '../campaign/pipeline.ts';
import { markApplied } from '../routes/applications.ts';
import { upsertAnswer } from '../profile/answers.ts';
import { normalizeQuestion } from '../profile/questions.ts';
import {
  dataRoot,
  parseApplicationAnswers,
  parseNeedsConfirmation,
  parseResponses,
  parseTracker,
  reportNumber,
  trackerFile,
  type DraftedAnswer,
  type TrackerRow,
} from './files.ts';
import { careerOpsSettings, cliFound, deepReview, importReviews, reviewRunJobs, runStatus, spendToday, startReviews, usedToday } from './index.ts';

/**
 * "Fill it with career-ops" on a by-hand job's Apply tab (Part C). Two steps:
 *
 * 1. Draft answers, with no one at the keyboard: the owner's own command-line tool runs career-ops's apply mode
 *    unattended for this job, which drafts the form's answers into the job's report and lists the questions only the
 *    person can answer. Per modes/apply.md ("Unattended runs"), such a run must "never ask, never wait and never submit".
 * 2. Open it in career-ops, with the owner there: a visible terminal in the career-ops folder runs the tool interactively
 *    in apply mode. career-ops fills the form in a browser it launches itself (modes/apply.md: "a Playwright browser this
 *    project launches"; AGENTS.md forbids attaching to the user's browser) and stops before Submit. The person submits.
 *
 * Nothing here submits anything: career-ops's LEGAL_DISCLAIMER.md lists "Auto-submitting applications without human
 * review" as unacceptable use. The job moves to Sent only when the owner presses "I've applied", or when career-ops's
 * own tracker (data/applications.md, updated by `node set-status.mjs --report <n> Applied` after the person confirms,
 * modes/apply.md Step 9) or the report's `**State:** submitted` says so.
 *
 * Spawning follows modes/_headless.md: `<cli> -p` is the one-shot form, and no blanket auto-approve flag is ever added.
 */

db.exec(`
  CREATE TABLE IF NOT EXISTS career_ops_apply (
    job_id         TEXT PRIMARY KEY,
    state          TEXT NOT NULL,
    report_path    TEXT,
    started_at     TEXT,
    finished_at    TEXT,
    exit_code      INTEGER,
    needs_kind     TEXT,
    needs_line     TEXT,
    needs_count    INTEGER,
    drafted        TEXT NOT NULL DEFAULT '[]',
    needs          TEXT NOT NULL DEFAULT '[]',
    owner_answers  TEXT NOT NULL DEFAULT '[]',
    output         TEXT NOT NULL DEFAULT '',
    tracker_status TEXT,
    applied_at     TEXT,
    updated_at     TEXT NOT NULL
  );
`);

// ── Which jobs: employer sites only ──────────────────────────────────────────

/** The employer application systems career-ops's apply mode documents quirks for (modes/apply.md, "Known ATS Quirks"). */
export const APPLY_ATS = { greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby', workable: 'Workable', workday: 'Workday' } as const;
export type ApplyAts = keyof typeof APPLY_ATS;

const BOARD_HOST = /(^|\.)(linkedin|indeed|glassdoor|ziprecruiter)\./i;

export interface ApplyGate {
  ok: boolean;
  ats: ApplyAts | null;
  atsName: string | null;
  url: string | null;
  /** One line for the panel when the block is hidden. */
  note: string | null;
}

/** Can career-ops fill this job's form? Only on an employer's own application system, never on a job board. */
export function applyGate(urls: (string | null | undefined)[]): ApplyGate {
  const list = urls.filter((u): u is string => !!u?.trim());
  for (const u of list) {
    const hit = detectAts(u);
    if (hit && hit.ats in APPLY_ATS) return { ok: true, ats: hit.ats as ApplyAts, atsName: APPLY_ATS[hit.ats as ApplyAts], url: u, note: null };
  }
  const board = list.some((u) => {
    try {
      return BOARD_HOST.test(`${new URL(u).hostname}.`);
    } catch {
      return false;
    }
  });
  return {
    ok: false,
    ats: null,
    atsName: null,
    url: null,
    note: board ? 'career-ops fills employer sites only, not LinkedIn or Indeed.' : 'career-ops fills employer sites only: Greenhouse, Lever, Ashby, Workable and Workday forms.',
  };
}

interface JobRow {
  id: string;
  url: string;
  apply_url_canonical: string | null;
  company: string;
  title: string;
}

const jobRow = (jobId: string) => get<JobRow>('SELECT id, url, apply_url_canonical, company, title FROM jobs WHERE id = ?', jobId);
export const jobGate = (j: JobRow) => applyGate([j.apply_url_canonical, j.url]);

// ── The stored draft ─────────────────────────────────────────────────────────

type DraftState = 'queued' | 'drafting' | 'drafted' | 'stopped' | 'failed';

interface Row {
  job_id: string;
  state: DraftState;
  report_path: string | null;
  started_at: string | null;
  finished_at: string | null;
  exit_code: number | null;
  needs_kind: string | null;
  needs_line: string | null;
  needs_count: number | null;
  drafted: string;
  needs: string;
  owner_answers: string;
  output: string;
  tracker_status: string | null;
  applied_at: string | null;
}

const parse = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};

const rowFor = (jobId: string) => get<Row>('SELECT * FROM career_ops_apply WHERE job_id = ?', jobId);

function save(jobId: string, patch: Partial<Omit<Row, 'job_id'>>) {
  const cur = rowFor(jobId);
  const next = { state: 'queued', report_path: null, started_at: null, finished_at: null, exit_code: null, needs_kind: null, needs_line: null, needs_count: null, drafted: '[]', needs: '[]', owner_answers: '[]', output: '', tracker_status: null, applied_at: null, ...cur, ...patch };
  run(
    `INSERT INTO career_ops_apply (job_id, state, report_path, started_at, finished_at, exit_code, needs_kind, needs_line, needs_count, drafted, needs, owner_answers, output, tracker_status, applied_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(job_id) DO UPDATE SET state = excluded.state, report_path = excluded.report_path, started_at = excluded.started_at, finished_at = excluded.finished_at,
       exit_code = excluded.exit_code, needs_kind = excluded.needs_kind, needs_line = excluded.needs_line, needs_count = excluded.needs_count, drafted = excluded.drafted,
       needs = excluded.needs, owner_answers = excluded.owner_answers, output = excluded.output, tracker_status = excluded.tracker_status, applied_at = excluded.applied_at, updated_at = excluded.updated_at`,
    jobId,
    next.state,
    next.report_path,
    next.started_at,
    next.finished_at,
    next.exit_code,
    next.needs_kind,
    next.needs_line,
    next.needs_count,
    next.drafted,
    next.needs,
    next.owner_answers,
    next.output,
    next.tracker_status,
    next.applied_at,
    now(),
  );
}

/** A drafting run older than this is taken as lost (the app restarted while it ran). */
const LOST_AFTER_MS = 45 * 60_000;

// ── Prompts ──────────────────────────────────────────────────────────────────

/** A posting link fit for a prompt: http(s) only, no whitespace. */
export function cleanUrl(u: string): string | null {
  try {
    const x = new URL(u.trim());
    return /^https?:$/.test(x.protocol) ? x.toString() : null;
  } catch {
    return null;
  }
}

/** A report file name fit for a prompt and a command line: `001-company-2026-11-20.md`, nothing else. */
export function cleanReportName(file: string): string | null {
  const b = path.basename(file);
  return /^[\w.-]{1,120}\.md$/.test(b) ? b : null;
}

const oneLine = (s: string, max: number) => s.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** Step 1: apply mode, unattended, drafting only. Given on stdin, never on a command line. */
export function draftPrompt(url: string, report: string, given: { question: string; answer: string }[] = []): string {
  return [
    'Use career-ops in apply mode (modes/apply.md) for one job, as an unattended run. Follow its "Unattended runs" rules: never ask, never wait and never submit.',
    `The posting: ${url}`,
    `Its evaluation report: reports/${report}`,
    'Only draft the answers. Open the form only in the browser career-ops launches itself. Never log in to any site. Never touch or solve a CAPTCHA. Never press Submit, Send or Apply.',
    'Draft only answers backed by the tailored CV, cv.md, config/profile.yml, the report, or the answers given below. Leave every other field blank. Do not guess or invent anything.',
    'List every question on the form in apply mode\'s response format: "### 1. [Exact form question]", then "> " and the response, or "> Ask candidate: ..." for a field left blank.',
    'Record the drafted answers in the report\'s "## Application Answers" section with application-answers.mjs and --state filled. Do not run set-status.mjs: nothing has been submitted.',
    "End with apply mode's needs_confirmation line.",
    ...(given.length ? ['', 'Answers the candidate gave for this application:', ...given.map((g) => `- ${oneLine(g.question, 300)}: ${oneLine(g.answer, 1000)}`)] : []),
  ].join('\n');
}

/** Step 2: apply mode with the person there. Built only from a fixed text and a checked report file name. */
export function openPrompt(report: string): string {
  return `Use career-ops in apply mode (modes/apply.md) for the job in reports/${report}. Open the posting at that report's URL in the browser career-ops launches, fill the form from the report's Application Answers, and stop before Submit. I will read the form and submit it myself.`;
}

// ── Starting the owner's tool ────────────────────────────────────────────────

export type DraftSpawner = (cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; input: string; onExit: (code: number | null, output: string) => void }) => void;

/** Like startReviews's starter, but keeps more output: the drafted questions are read from it. */
const realSpawner: DraftSpawner = (cmd, args, opts) => {
  // `shell` only on Windows, so a .cmd shim is found; the command line holds just the checked tool name and "-p".
  const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, windowsHide: true, shell: process.platform === 'win32' });
  let out = '';
  const keep = (b: Buffer) => {
    out = (out + b.toString()).slice(-200_000);
  };
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);
  child.on('error', (e) => opts.onExit(-1, `${out}\n${e.message}`));
  child.on('exit', (code) => opts.onExit(code, out));
  child.stdin?.end(opts.input);
};
let spawner: DraftSpawner = realSpawner;
/** Swap the process starter (tests). */
export const setDraftSpawner = (s: DraftSpawner | null) => void (spawner = s ?? realSpawner);

const requireOn = () => {
  const s = careerOpsSettings();
  if (!s.enabled || !s.folder) throw new AppError(409, 'CAREER_OPS_OFF', 'Switch the career-ops integration on and choose its folder first (Settings, Integrations).');
  if (!/^[\w.-]+$/.test(s.cli)) throw new AppError(400, 'BAD_CLI', 'The command name may only hold letters, digits, dots and dashes.');
  return s;
};

function requireHandJob(jobId: string): JobRow {
  const j = jobRow(jobId);
  if (!j) throw new AppError(404, 'NOT_FOUND', 'No such job.');
  const st = pipelineState(jobId);
  if (st?.lane !== 'hand') throw new AppError(409, 'NOT_BY_HAND', 'career-ops fills by-hand jobs only.');
  if (st.state === 'submitted') throw new AppError(409, 'SENT', 'You have applied to this one already.');
  const gate = jobGate(j);
  if (!gate.ok) throw new AppError(409, 'NOT_EMPLOYER_SITE', gate.note ?? 'career-ops fills employer sites only.');
  return j;
}

// career-ops's apply mode alone is about 58,000 characters of instructions (roughly 15,000 tokens) before its shared
// rules, the report, the CV and the form itself: the floor of what one drafting run costs on the owner's own account.
export const DRAFT_ESTIMATE = 'at least about 20,000 tokens';

/**
 * Step 1. Draft the form's answers with career-ops. The owner presses the button; nothing starts on its own. When
 * career-ops has no report for the job yet, its review is started first and the draft follows when the report is read.
 */
export function startDraft(jobId: string): { state: DraftState; message: string } {
  const s = requireOn();
  const j = requireHandJob(jobId);
  const cur = rowFor(jobId);
  if (cur?.state === 'drafting' && cur.started_at && Date.now() - Date.parse(cur.started_at) < LOST_AFTER_MS) throw new AppError(409, 'RUNNING', 'career-ops is drafting this one now.');
  const busy = get<{ job_id: string }>("SELECT job_id FROM career_ops_apply WHERE state = 'drafting' AND job_id != ? AND started_at > ?", jobId, new Date(Date.now() - LOST_AFTER_MS).toISOString());
  if (busy) throw new AppError(409, 'RUNNING', 'career-ops is drafting answers for another job; try again when it is done.');
  if (usedToday() >= s.dailyReviews) throw new AppError(429, 'DAILY_LIMIT', `Today's limit of ${s.dailyReviews} career-ops runs is used. Raise it in Settings, Integrations, or try tomorrow.`);

  let review = deepReview(jobId);
  if (!review) {
    importReviews();
    review = deepReview(jobId);
  }
  if (!review) {
    // No report yet: apply mode reads the job's report (modes/apply.md, Step 2), so review it first.
    if (!reviewRunJobs().includes(jobId)) {
      if (runStatus().running) throw new AppError(409, 'RUNNING', 'A career-ops review run is going. Draft the answers when it is done.');
      const r = startReviews([jobId], { only: true });
      if (!r.started) throw new AppError(429, 'DAILY_LIMIT', r.message);
    }
    save(jobId, { state: 'queued', started_at: now(), finished_at: null, exit_code: null, needs_kind: null, needs_line: null });
    return { state: 'queued', message: 'career-ops is reviewing this job first. The answers are drafted as soon as its report is read.' };
  }
  return runDraft(j, review.reportPath, s);
}

function runDraft(j: JobRow, reportPath: string, s = requireOn()): { state: DraftState; message: string } {
  const report = cleanReportName(reportPath);
  const url = cleanUrl(jobGate(j).url ?? '');
  if (!report || !url) throw new AppError(409, 'BAD_REPORT', "This job's report or link cannot be passed to career-ops.");
  const given = parse<{ question: string; answer: string }[]>(rowFor(j.id)?.owner_answers, []);
  spendToday(1);
  save(j.id, { state: 'drafting', report_path: reportPath, started_at: now(), finished_at: null, exit_code: null, needs_kind: null, needs_line: null, needs_count: null, output: '' });
  logEvent('careerops', `career-ops is drafting the answers for ${j.title} at ${j.company}`, j.id);
  spawner(s.cli, ['-p'], {
    cwd: s.folder,
    env: { ...process.env },
    input: draftPrompt(url, report, given),
    onExit: (code, output) => {
      finishDraft(j.id, code, output);
      afterImport(); // a draft that waited for this one can start now
      emit({ type: 'jobs-changed' });
    },
  });
  return { state: 'drafting', message: `career-ops is drafting the answers with ${s.cli}. This takes a few minutes; it never submits.` };
}

/** Read what a drafting run left: the report's Application Answers, its listed questions and the needs_confirmation line. */
export function finishDraft(jobId: string, code: number | null, output: string) {
  const cur = rowFor(jobId);
  const s = careerOpsSettings();
  const needs = parseNeedsConfirmation(output);
  const blocks = parseResponses(output);
  let section = null;
  if (cur?.report_path && s.folder && insideRoot(cur.report_path)) {
    try {
      section = parseApplicationAnswers(fs.readFileSync(cur.report_path, 'utf8'));
    } catch {
      section = null;
    }
  }
  const key = (q: string) => normalizeQuestion(q) || q.trim().toLowerCase();
  // Only what career-ops wrote: the report's recorded answers first, then its listed responses. Nothing is filled in here.
  let drafted: DraftedAnswer[] = (section?.answers ?? []).filter((a) => a.answer.trim());
  if (!drafted.length) drafted = blocks.filter((b) => b.answer).map((b) => ({ question: b.question, answer: b.answer!, kind: 'text' as const }));
  const have = new Set(drafted.map((a) => key(a.question)));
  const needQs: string[] = [];
  for (const q of [...blocks.filter((b) => b.ask !== null).map((b) => b.question), ...(section?.answers ?? []).filter((a) => !a.answer.trim()).map((a) => a.question)]) {
    const k = key(q);
    if (!have.has(k)) {
      have.add(k);
      needQs.push(q);
    }
  }
  const count = Math.max(needQs.length, needs?.kind === 'apply_input' ? (needs.count ?? 0) : 0);
  const state: DraftState = needs && needs.kind !== 'apply_input' ? 'stopped' : drafted.length || needs ? 'drafted' : 'failed';
  save(jobId, {
    state,
    finished_at: now(),
    exit_code: code,
    needs_kind: needs?.kind ?? null,
    needs_line: needs?.line ?? null,
    needs_count: count,
    drafted: JSON.stringify(drafted.slice(0, 200)),
    needs: JSON.stringify(needQs.slice(0, 100)),
    output: output.slice(-4000),
  });
}

function insideRoot(file: string): boolean {
  const s = careerOpsSettings();
  if (!s.folder) return false;
  const root = path.resolve(dataRoot(s.folder, s.dataFolder));
  return path.resolve(file).startsWith(root + path.sep);
}

/** After career-ops's reports are read: start drafts that waited for a review, and notice applications it tracked. */
export function afterImport() {
  const s = careerOpsSettings();
  if (!s.enabled || !s.folder) return;
  for (const q of all<{ job_id: string }>("SELECT job_id FROM career_ops_apply WHERE state = 'queued'")) {
    // One draft at a time: a queued one waits for the next read when another is running.
    if (get("SELECT 1 FROM career_ops_apply WHERE state = 'drafting' AND started_at > ?", new Date(Date.now() - LOST_AFTER_MS).toISOString())) break;
    const review = deepReview(q.job_id);
    const j = jobRow(q.job_id);
    try {
      if (review && j) runDraft(requireHandJob(q.job_id), review.reportPath);
      else if (!reviewRunJobs().includes(q.job_id)) save(q.job_id, { state: 'failed', finished_at: now(), needs_line: 'career-ops wrote no report for this job, so nothing was drafted.' });
    } catch (e) {
      save(q.job_id, { state: 'failed', finished_at: now(), needs_line: (e as Error).message.slice(0, 300) });
    }
  }
  syncApplied();
}

// ── Saving the person's answers ──────────────────────────────────────────────

/**
 * The person's answers to the questions career-ops left for them. Each goes into the answer bank as the owner's own
 * (server/profile/answers.ts), so this app and the next career-ops draft both reuse it. Empty answers are skipped:
 * nothing is ever guessed.
 */
export function saveNeededAnswers(jobId: string, answers: { question: string; answer: string }[]): { saved: number } {
  const cur = rowFor(jobId);
  if (!cur) throw new AppError(404, 'NOT_FOUND', 'career-ops has not drafted this job yet.');
  const asked = new Map(parse<string[]>(cur.needs, []).map((q) => [q.trim(), q]));
  const given = parse<{ question: string; answer: string }[]>(cur.owner_answers, []);
  let saved = 0;
  for (const a of answers) {
    const q = asked.get(a.question.trim());
    const answer = a.answer.trim();
    if (!q || !answer) continue;
    upsertAnswer({ question: q, answer }, 'owner');
    const i = given.findIndex((g) => g.question === q);
    if (i >= 0) given[i] = { question: q, answer };
    else given.push({ question: q, answer });
    saved++;
  }
  save(jobId, { owner_answers: JSON.stringify(given) });
  return { saved };
}

// ── Step 2: open it in career-ops ────────────────────────────────────────────

/** Single-quoted for a POSIX shell. */
export const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** Single-quoted for PowerShell. */
export const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;

export interface Launch {
  cmd: string;
  args: string[];
  /** Windows: the arguments are already quoted for cmd.exe and are passed as they are. */
  verbatim: boolean;
  /** macOS: a small script to write before running `cmd`. */
  script?: { file: string; text: string };
}

/**
 * How to open a visible terminal in the career-ops folder running the tool with the prompt. Every piece is checked
 * first: the tool name is letters, digits, dots and dashes; the prompt is a fixed text plus a checked report file name;
 * the folder may not hold a quote, a percent sign or a line break (cmd.exe would read them). Returns null when there is
 * no safe way on this system; the panel then offers the command to copy.
 */
export function launchFor(platform: NodeJS.Platform, folder: string, cli: string, prompt: string): Launch | null {
  if (!/^[\w.-]+$/.test(cli)) return null;
  if (!/^[\w .,:;'()/-]+$/.test(prompt)) return null;
  if (!folder || /["%\r\n\0]/.test(folder)) return null;
  if (platform === 'win32') {
    // cmd /d /s /c "start "" /D "<folder>" <cli> "<prompt>"": `start` opens a new console window in that folder.
    return { cmd: 'cmd.exe', args: ['/d', '/s', '/c', `"start "" /D "${folder}" ${cli} "${prompt}""`], verbatim: true };
  }
  if (platform === 'darwin') {
    const file = path.join(os.tmpdir(), `careerops-apply-${process.pid}.command`);
    return { cmd: 'open', args: ['-a', 'Terminal', file], verbatim: false, script: { file, text: `#!/bin/sh\ncd ${shQuote(folder)} && exec ${shQuote(cli)} ${shQuote(prompt)}\n` } };
  }
  return null;
}

/** The same, for the owner to paste into their own terminal. */
export function copyCommand(platform: NodeJS.Platform, folder: string, cli: string, prompt: string): string {
  const dir = folder || 'path/to/career-ops';
  return platform === 'win32' ? `Set-Location -LiteralPath ${psQuote(dir)}; ${cli} ${psQuote(prompt)}` : `cd ${shQuote(dir)} && ${cli} ${shQuote(prompt)}`;
}

export type Opener = (l: Launch) => void;
const realOpener: Opener = (l) => {
  if (l.script) {
    fs.writeFileSync(l.script.file, l.script.text, { mode: 0o700 });
    fs.chmodSync(l.script.file, 0o700);
  }
  const child = spawn(l.cmd, l.args, { detached: true, stdio: 'ignore', windowsHide: false, windowsVerbatimArguments: l.verbatim, shell: false });
  child.on('error', () => undefined);
  child.unref();
};
let opener: Opener = realOpener;
/** Swap the terminal opener (tests). */
export const setOpener = (o: Opener | null) => void (opener = o ?? realOpener);

/** Step 2: the person's button. Opens a terminal running career-ops interactively; the person submits, never this app. */
export function openInCareerOps(jobId: string, platform: NodeJS.Platform = process.platform): { opened: boolean; command: string; message: string } {
  const s = requireOn();
  requireHandJob(jobId);
  const cur = rowFor(jobId);
  if (!cur || cur.state !== 'drafted' || !cur.report_path) throw new AppError(409, 'NOT_DRAFTED', 'Draft the answers with career-ops first (step 1).');
  const report = cleanReportName(cur.report_path);
  if (!report) throw new AppError(409, 'BAD_REPORT', "This job's report name cannot be passed to career-ops.");
  const prompt = openPrompt(report);
  const command = copyCommand(platform, s.folder, s.cli, prompt);
  const l = launchFor(platform, s.folder, s.cli, prompt);
  if (!l) return { opened: false, command, message: 'This system cannot open a terminal from here. Copy the command and run it in your own terminal.' };
  opener(l);
  logEvent('careerops', 'Opened career-ops to fill the form (it stops before Submit)', jobId);
  return { opened: true, command, message: 'A terminal is open in your career-ops folder. It fills the form in its own browser window and stops before Submit. Submit it yourself, then press "I\'ve applied".' };
}

// ── Outcome: career-ops's tracker says Applied ───────────────────────────────

/** Does career-ops record this report's application as sent? Its tracker first, then the report's own section. */
export function trackerSays(reportPath: string, rows?: TrackerRow[] | null): { status: string; from: 'tracker' | 'report' } | null {
  const n = reportNumber(reportPath);
  if (n !== null && rows) {
    const hit = rows.find((r) => r.report === n && r.sent);
    if (hit) return { status: hit.status, from: 'tracker' };
  }
  if (!insideRoot(reportPath)) return null;
  try {
    const sec = parseApplicationAnswers(fs.readFileSync(reportPath, 'utf8'));
    if (sec?.state === 'submitted') return { status: 'submitted', from: 'report' };
  } catch {
    /* gone */
  }
  return null;
}

function readTracker(): TrackerRow[] | null {
  const s = careerOpsSettings();
  if (!s.folder) return null;
  const f = trackerFile(dataRoot(s.folder, s.dataFolder));
  if (!f) return null;
  try {
    return parseTracker(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

/** Move a by-hand job to Sent the way "I've applied" does. Returns true when it moved. */
export function moveToSent(jobId: string): boolean {
  const st = pipelineState(jobId);
  if (!st || st.lane !== 'hand' || st.state === 'submitted' || st.state === 'skipped') return false;
  const app = get<{ id: string }>("SELECT id FROM applications WHERE job_id = ? AND status != 'sent' ORDER BY created_at DESC LIMIT 1", jobId);
  if (app) {
    markApplied(app.id, 'career-ops');
    return true;
  }
  if (!canTransition(st.state, 'submitted')) return false;
  transition(jobId, 'submitted', { reason: "Applied by you (career-ops's tracker says Applied)" });
  run("UPDATE jobs SET stage = 'applied', updated_at = ? WHERE id = ?", now(), jobId);
  logEvent('applied', 'Applied (career-ops tracker)', jobId);
  emit({ type: 'jobs-changed' });
  return true;
}

/** One job, on panel open. */
export function checkApplied(jobId: string, rows: TrackerRow[] | null = readTracker()): { status: string; from: 'tracker' | 'report'; moved: boolean } | null {
  const review = deepReview(jobId);
  if (!review) return null;
  const said = trackerSays(review.reportPath, rows);
  if (!said) return null;
  const moved = moveToSent(jobId);
  // Noted on a draft row when there is one (never creates one: a new row would read as a queued draft).
  if (rowFor(jobId)) save(jobId, { tracker_status: said.status, applied_at: rowFor(jobId)?.applied_at ?? now() });
  return { ...said, moved };
}

/** Every reviewed by-hand job still open, on each read of career-ops's files (the engine's by-hand clock, and after runs). */
export function syncApplied(): { moved: number } {
  const rows = readTracker();
  let moved = 0;
  const open = all<{ job_id: string }>(
    `SELECT r.job_id FROM career_ops_reviews r JOIN pipeline p ON p.job_id = r.job_id WHERE p.lane = 'hand' AND p.state NOT IN ('submitted', 'skipped')`,
  );
  for (const o of open) if (checkApplied(o.job_id, rows)?.moved) moved++;
  return { moved };
}

// ── What the panel shows ─────────────────────────────────────────────────────

export interface ApplyView {
  on: boolean;
  gate: ApplyGate;
  company: string;
  hasReview: boolean;
  state: DraftState | 'none';
  startedAt: string | null;
  finishedAt: string | null;
  /** A stop line from career-ops (blacklist, posting closed…) or why the run failed. */
  message: string | null;
  drafted: DraftedAnswer[];
  needs: { question: string; saved: string | null }[];
  needsCount: number;
  total: number;
  command: string | null;
  cliFound: boolean;
  applied: { status: string; from: 'tracker' | 'report'; moved: boolean } | null;
  estimate: string;
  usedToday: number;
  dailyLimit: number;
}

const found = new Map<string, { at: number; ok: boolean }>();
/** The panel polls while a draft runs; look the command up at most once a minute. */
function cliFoundCached(name: string): boolean {
  const c = found.get(name);
  if (c && Date.now() - c.at < 60_000) return c.ok;
  const ok = cliFound(name);
  found.set(name, { at: Date.now(), ok });
  return ok;
}

export function applyView(jobId: string): ApplyView {
  const s = careerOpsSettings();
  const j = jobRow(jobId);
  if (!j) throw new AppError(404, 'NOT_FOUND', 'No such job.');
  const on = s.enabled && !!s.folder;
  const gate = jobGate(j);
  // On panel open: has career-ops's tracker recorded this one as sent?
  const applied = on && gate.ok ? checkApplied(jobId) : null;
  let cur = rowFor(jobId);
  if (cur?.state === 'drafting' && cur.started_at && Date.now() - Date.parse(cur.started_at) > LOST_AFTER_MS) {
    save(jobId, { state: 'failed', finished_at: now(), needs_line: 'The drafting run was lost (the app restarted while it ran). Draft again.' });
    cur = rowFor(jobId);
  }
  const drafted = parse<DraftedAnswer[]>(cur?.drafted, []);
  const given = new Map(parse<{ question: string; answer: string }[]>(cur?.owner_answers, []).map((g) => [g.question, g.answer]));
  const needs = parse<string[]>(cur?.needs, []).map((q) => ({ question: q, saved: given.get(q) ?? null }));
  const needsCount = Math.max(cur?.needs_count ?? 0, needs.length);
  const report = cur?.report_path ? cleanReportName(cur.report_path) : null;
  return {
    on,
    gate,
    company: j.company,
    hasReview: !!deepReview(jobId),
    state: cur?.state ?? 'none',
    startedAt: cur?.started_at ?? null,
    finishedAt: cur?.finished_at ?? null,
    message: cur && (cur.state === 'stopped' || cur.state === 'failed') ? (cur.needs_line ?? (cur.exit_code ? `${s.cli} stopped with code ${cur.exit_code}. ${cur.output.trim().split('\n').slice(-2).join(' ').slice(0, 240)}` : 'career-ops drafted nothing for this form.')) : null,
    drafted,
    needs,
    needsCount,
    total: drafted.length + needsCount,
    command: on && report ? copyCommand(process.platform, s.folder, s.cli, openPrompt(report)) : null,
    cliFound: on ? cliFoundCached(s.cli) : false,
    applied,
    estimate: `One run, ${DRAFT_ESTIMATE} on your own ${s.cli} account (not this app's budget), counted in your daily career-ops limit.`,
    usedToday: usedToday(),
    dailyLimit: s.dailyReviews,
  };
}

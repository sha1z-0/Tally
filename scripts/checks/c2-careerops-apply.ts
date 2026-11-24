import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Harness } from '../lib/harness.ts';

/**
 * Part C: "Fill it with career-ops" on a by-hand job's Apply tab. A stand-in career-ops folder (fixtures/careerops, made
 * up) is copied into the sandbox; career-ops is never installed or run, the owner's tool is a fake process starter, and
 * no terminal is opened. Covers the employer-sites-only gate, reading drafted answers and the needs_confirmation line,
 * saving the person's answers to the answer bank, the tracker saying Applied moving the job to Sent, that nothing ever
 * submits, and that the terminal command's arguments are checked and quoted.
 */
export default async function c2CareerOpsApply({ check, section }: Harness) {
  const { ROOT, DATA_DIR } = await import('../../server/config.ts');
  const { run, get, all, now, getSetting, setSetting } = await import('../../server/db.ts');
  const { AppError } = await import('../../server/errors.ts');
  const F = await import('../../server/careerops/files.ts');
  const CO = await import('../../server/careerops/index.ts');
  const A = await import('../../server/careerops/apply.ts');
  const { transition, pipelineState } = await import('../../server/campaign/pipeline.ts');
  const { setLane } = await import('../../server/campaign/lanes.ts');
  const { careerOpsRoutes } = await import('../../server/careerops/routes.ts');
  const { default: Fastify } = await import('fastify');

  const folder = path.join(DATA_DIR, `careerops-apply-${crypto.randomBytes(3).toString('hex')}`);
  fs.cpSync(path.join(ROOT, 'fixtures', 'careerops'), folder, { recursive: true });
  const runOutput = fs.readFileSync(path.join(folder, 'apply-run-output.txt'), 'utf8');
  const report3 = path.join(folder, 'reports', '003-wren-atlas-2026-11-22.md');
  const tracker = path.join(folder, 'data', 'applications.md');
  // Other modules' career-ops checks spend from the same day's count in a full run: this module starts from zero.
  setSetting('careerops.run', { ...getSetting<Record<string, unknown>>('careerops.run', {}), perDay: {} });
  const on = () => CO.saveCareerOpsSettings({ enabled: true, folder, dataFolder: '', cli: 'claude', dailyReviews: 20 });
  const off = () => CO.saveCareerOpsSettings({ enabled: false, folder: '', dataFolder: '' });

  /** Every file in the career-ops folder except the lane inbox this app writes, hashed. */
  const snapshot = () => {
    const out: Record<string, string> = {};
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (path.relative(folder, p).replace(/\\/g, '/') !== F.LANE_INBOX) out[path.relative(folder, p)] = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
      }
    };
    walk(folder);
    return out;
  };

  const app = Fastify();
  app.setErrorHandler((err: Error, _req, reply) => {
    if (err instanceof AppError) return reply.status(err.status).send({ error: err.code, message: err.message });
    return reply.status((err as { statusCode?: number }).statusCode ?? 500).send({ error: 'X', message: err.message });
  });
  await app.register(careerOpsRoutes);
  await app.ready();

  /** A by-hand job, ready for the owner, with its written application (like the B2 checks). */
  const readyJob = (url: string, company = 'Wren Atlas', title = 'Senior-track Frontend Engineer') => {
    const id = `c2-${crypto.randomBytes(3).toString('hex')}`;
    run(
      `INSERT INTO jobs (id, fingerprint, source, url, title, company, location, category, found_at, updated_at, apply_url_canonical) VALUES (?, ?, 'test', ?, ?, ?, 'Remote', 'web', ?, ?, ?)`,
      id,
      id,
      url,
      title,
      company,
      now(),
      now(),
      url,
    );
    for (const s of ['found', 'filtered', 'scored', 'selected'] as const) transition(id, s);
    setLane(id, 'hand', { by: 'pick' });
    for (const s of ['writing', 'written', 'filling'] as const) transition(id, s);
    transition(id, 'needs_you', { reason: 'Ready for you: the CV, the letter and the answers are ready to paste.' });
    const appId = `c2app-${crypto.randomBytes(3).toString('hex')}`;
    run(
      `INSERT INTO applications (id, job_id, status, subject, cover_letter, notes, answers, channel, reason, lane, created_at, updated_at)
       VALUES (?, ?, 'needs_you', 'Application', 'Dear team, I build route planning screens.', '{}', '[]', 'ats', 'Ready for you', 'hand', ?, ?)`,
      appId,
      id,
      now(),
      now(),
    );
    return { id, appId };
  };

  const reviewCalls: { args: string[]; input: string; onExit: (code: number | null, out: string) => void }[] = [];
  const draftCalls: { cmd: string; args: string[]; cwd: string; input: string; onExit: (code: number | null, out: string) => void }[] = [];
  const opened: import('../../server/careerops/apply.ts').Launch[] = [];
  CO.setSpawner((_cmd, args, opts) => void reviewCalls.push({ args, input: opts.input, onExit: opts.onExit }));
  A.setDraftSpawner((cmd, args, opts) => void draftCalls.push({ cmd, args, cwd: opts.cwd, input: opts.input, onExit: opts.onExit }));
  A.setOpener((l) => void opened.push(l));
  const before = snapshot();

  section('C2 career-ops apply: employer sites only');

  await check('the gate: Greenhouse, Lever, Ashby, Workable and Workday forms; never LinkedIn or Indeed', () => {
    for (const [u, name] of [
      ['https://job-boards.greenhouse.io/wrenatlas/jobs/4471002', 'Greenhouse'],
      ['https://jobs.lever.co/saltmarsh/1b2c3d4e-0000-4000-8000-000000000001/apply', 'Lever'],
      ['https://jobs.ashbyhq.com/copperbeam/2f9a1c3e-0000-4000-8000-000000000002', 'Ashby'],
      ['https://apply.workable.com/harrowmede/j/AB12CD34EF/', 'Workable'],
      ['https://lanternfish.wd3.myworkdayjobs.com/en-US/careers/job/Remote/Engineer_R-1001', 'Workday'],
    ]) {
      const g = A.applyGate([u]);
      assert.equal(g.ok, true, u);
      assert.equal(g.atsName, name);
    }
    for (const u of ['https://www.linkedin.com/jobs/view/4000001', 'https://www.indeed.com/viewjob?jk=abc123']) {
      const g = A.applyGate([u]);
      assert.equal(g.ok, false);
      assert.equal(g.note, 'career-ops fills employer sites only, not LinkedIn or Indeed.');
    }
    assert.equal(A.applyGate(['https://careers.tidewell.example.org/openings/88']).ok, false, "an employer's own page with no known form system");
    assert.equal(A.applyGate(['https://www.linkedin.com/jobs/view/4000002', 'https://job-boards.greenhouse.io/wrenatlas/jobs/4471002']).ok, true, 'the employer link wins over a board link');
  });

  await check('a LinkedIn or Indeed job is refused before anything starts, and its panel says why', async () => {
    on();
    const { id } = readyJob(`https://www.linkedin.com/jobs/view/${crypto.randomInt(4_000_000, 9_000_000)}`, 'Saltmarsh Learning', 'Frontend Developer');
    assert.throws(() => A.startDraft(id), (e: unknown) => e instanceof AppError && e.code === 'NOT_EMPLOYER_SITE');
    const r = await app.inject({ method: 'GET', url: `/api/careerops/apply/${id}` });
    assert.equal(r.statusCode, 200, r.body);
    const v = JSON.parse(r.body);
    assert.deepEqual([v.gate.ok, v.gate.note], [false, 'career-ops fills employer sites only, not LinkedIn or Indeed.']);
    assert.equal(draftCalls.length + reviewCalls.length, 0);
  });

  section('C2 career-ops apply: reading what it drafted');

  await check("the report's Application Answers: date, state, every answer; blanks and files are not answers", () => {
    const s = F.parseApplicationAnswers(fs.readFileSync(report3, 'utf8'))!;
    assert.deepEqual([s.date, s.state], ['2026-11-23', 'filled']);
    assert.deepEqual(
      s.answers.map((a) => [a.kind, a.question, a.answer]),
      [
        ['text', 'Why do you want to work at Wren Atlas?', 'Route planning for small fleets is the kind of screen-heavy product I like building,\nand your stack is the one I use every day.'],
        ['text', 'Have you worked with map or routing libraries before? Which ones?', ''],
        ['choice', 'Are you able to work remotely from your current country?', 'Yes'],
        ['choice', 'How did you hear about this role?', 'Company website'],
        ['field', 'Years of experience with React', '2'],
        ['field', 'What is the earliest date you could start?', ''],
      ],
    );
    assert.equal(F.parseApplicationAnswers(fs.readFileSync(path.join(folder, 'reports', '001-quillstone-analytics-2026-11-20.md'), 'utf8')), null, 'a report with no section');
    const fenced = '# R\n\n```\n## Application Answers\n```\n';
    assert.equal(F.parseApplicationAnswers(fenced), null, 'a heading inside a code block is not the section');
  });

  await check('the run output: the needs_confirmation line and the listed questions', () => {
    assert.deepEqual(F.parseNeedsConfirmation(runOutput), { kind: 'apply_input', count: 2, line: 'needs_confirmation: apply_input 2 questions - answer them, then rerun' });
    assert.equal(F.parseNeedsConfirmation('needs_confirmation: blacklist "Wren Atlas" - rerun with "apply anyway" to draft')?.kind, 'blacklist');
    assert.equal(F.parseNeedsConfirmation('all done'), null);
    const b = F.parseResponses(runOutput);
    assert.equal(b.length, 5);
    assert.deepEqual(b.filter((x) => x.ask).map((x) => x.question), ['What is the earliest date you could start?', 'Have you worked with map or routing libraries before? Which ones?']);
    assert.equal(b[1].answer, '2');
  });

  section('C2 career-ops apply: step 1, draft the answers');

  const job = readyJob('https://job-boards.greenhouse.io/wrenatlas/jobs/4471002');

  await check("drafting: the owner's tool runs apply mode unattended, on stdin, with no auto-approve flag", () => {
    on();
    const used = CO.usedToday();
    const r = A.startDraft(job.id);
    assert.equal(r.state, 'drafting', r.message);
    assert.equal(reviewCalls.length, 0, 'the report was already there: no review needed');
    assert.equal(draftCalls.length, 1);
    const c = draftCalls[0];
    assert.deepEqual([c.cmd, c.args, c.cwd], ['claude', ['-p'], folder], 'only the one-shot flag (modes/_headless.md)');
    assert.ok(!c.args.some((a) => /dangerously|skip-permissions|yolo|always-approve|full-auto|auto-approve/i.test(a)));
    assert.match(c.input, /apply mode \(modes\/apply\.md\).*unattended/);
    assert.match(c.input, /never ask, never wait and never submit/);
    assert.match(c.input, /Never press Submit, Send or Apply/);
    assert.match(c.input, /Never log in to any site\. Never touch or solve a CAPTCHA/);
    assert.match(c.input, /Do not run set-status\.mjs: nothing has been submitted/);
    assert.match(c.input, /The posting: https:\/\/job-boards\.greenhouse\.io\/wrenatlas\/jobs\/4471002\n/);
    assert.match(c.input, /reports\/003-wren-atlas-2026-11-22\.md/);
    assert.equal(CO.usedToday(), used + 1, "counted in the daily career-ops limit");
    assert.throws(() => A.startDraft(job.id), /drafting this one now/);
    assert.equal(pipelineState(job.id)?.state, 'needs_you', 'drafting never moves the job');
  });

  await check('when it ends: N of the form\'s M questions drafted, K left for the person, nothing made up', async () => {
    draftCalls[0].onExit(0, runOutput);
    const v = A.applyView(job.id);
    assert.equal(v.state, 'drafted');
    assert.deepEqual(v.drafted.map((d) => d.question), ['Why do you want to work at Wren Atlas?', 'Are you able to work remotely from your current country?', 'How did you hear about this role?', 'Years of experience with React']);
    assert.deepEqual(v.needs.map((n) => [n.question, n.saved]), [
      ['What is the earliest date you could start?', null],
      ['Have you worked with map or routing libraries before? Which ones?', null],
    ], 'in the order the form asks them');
    assert.deepEqual([v.drafted.length, v.needsCount, v.total], [4, 2, 6]);
    assert.ok(v.command?.includes('reports/003-wren-atlas-2026-11-22.md'));
    const http = await app.inject({ method: 'GET', url: `/api/careerops/apply/${job.id}` });
    assert.equal(JSON.parse(http.body).total, 6);
  });

  await check('a run that stops (posting closed) shows its line, and one that drafts nothing is a failure, not answers', () => {
    const other = readyJob(`https://jobs.lever.co/saltmarsh/${crypto.randomUUID()}`, 'Saltmarsh Learning', 'Frontend Developer');
    run('INSERT INTO career_ops_reviews (job_id, report_path, reviewed_at) VALUES (?, ?, ?)', other.id, path.join(folder, 'reports', '001-quillstone-analytics-2026-11-20.md'), now());
    A.startDraft(other.id);
    draftCalls.at(-1)!.onExit(0, 'needs_confirmation: posting_closed Saltmarsh Learning - rerun with the reason to apply anyway');
    const v = A.applyView(other.id);
    assert.equal(v.state, 'stopped');
    assert.match(v.message ?? '', /posting_closed/);
    assert.equal(v.drafted.length, 0);
    A.startDraft(other.id);
    draftCalls.at(-1)!.onExit(1, 'Error: something went wrong');
    const w = A.applyView(other.id);
    assert.equal(w.state, 'failed');
    assert.equal(w.drafted.length + w.needs.length, 0);
    assert.match(w.message ?? '', /code 1/);
  });

  await check('with no report yet, its review starts first; a review that writes none fails the draft plainly', () => {
    // Another by-hand job also waits for a review: one job's button must review that job only.
    const waiting = readyJob(`https://apply.workable.com/fernhollow/j/${crypto.randomBytes(5).toString('hex').toUpperCase()}/`, 'Fernhollow Studio', 'Frontend Developer');
    const nr = readyJob(`https://apply.workable.com/harrowmede/j/${crypto.randomBytes(5).toString('hex').toUpperCase()}/`, 'Harrowmede Health', 'Web Developer');
    const used = CO.usedToday();
    const r = A.startDraft(nr.id);
    assert.equal(r.state, 'queued');
    assert.equal(reviewCalls.length, 1, 'the existing review run was started for it');
    assert.equal(CO.usedToday(), used + 1, 'one review counted, not every waiting job');
    const inbox = fs.readFileSync(path.join(folder, F.LANE_INBOX), 'utf8');
    assert.ok(inbox.includes('harrowmede') && !inbox.includes('fernhollow'), 'only this job went to career-ops');
    void waiting;
    assert.match(reviewCalls[0].input, /evaluation-only mode/);
    const drafts = draftCalls.length;
    reviewCalls[0].onExit(0, 'done');
    assert.equal(draftCalls.length, drafts, 'no report, so no draft');
    const v = A.applyView(nr.id);
    assert.equal(v.state, 'failed');
    assert.match(v.message ?? '', /wrote no report/);
  });

  section('C2 career-ops apply: the person\'s answers');

  await check("saving answers: each goes into the answer bank as the owner's; blanks and unasked questions are not saved", async () => {
    const r = await app.inject({
      method: 'POST',
      url: `/api/careerops/apply/${job.id}/answers`,
      payload: {
        answers: [
          { question: 'What is the earliest date you could start?', answer: 'Two weeks after an offer' },
          { question: 'Have you worked with map or routing libraries before? Which ones?', answer: '   ' },
          { question: 'What is your favourite colour?', answer: 'Blue' },
        ],
      },
    });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(JSON.parse(r.body).saved, 1);
    const bank = all<{ question_raw: string; answer: string; source: string }>('SELECT question_raw, answer, source FROM answer_bank WHERE answer != ?', '');
    assert.deepEqual(
      bank.filter((b) => /earliest date you could start/.test(b.question_raw)).map((b) => [b.answer, b.source]),
      [['Two weeks after an offer', 'owner']],
    );
    assert.ok(!bank.some((b) => /favourite colour|map or routing/.test(b.question_raw)));
    const v = A.applyView(job.id);
    assert.equal(v.needs.find((n) => /earliest/.test(n.question))?.saved, 'Two weeks after an offer');
  });

  await check('drafting again gives career-ops the answers the person saved, as apply mode allows', () => {
    A.startDraft(job.id);
    assert.match(draftCalls.at(-1)!.input, /Answers the candidate gave for this application:\n- What is the earliest date you could start\?: Two weeks after an offer/);
    draftCalls.at(-1)!.onExit(0, runOutput);
  });

  section('C2 career-ops apply: step 2, open it in career-ops');

  await check('the terminal command: checked pieces, quoted for cmd.exe; nothing from the posting on the command line', () => {
    const prompt = A.openPrompt('003-wren-atlas-2026-11-22.md');
    const dir = 'C:\\Tools\\career ops';
    const w = A.launchFor('win32', dir, 'claude', prompt)!;
    assert.deepEqual([w.cmd, w.verbatim, w.args.slice(0, 3)], ['cmd.exe', true, ['/d', '/s', '/c']]);
    assert.equal(w.args[3], `"start "" /D "C:\\Tools\\career ops" claude "${prompt}""`);
    assert.ok(!/[%&|<>^]/.test(w.args[3].replace(/"start "" \/D "[^"]*" claude "/, '')), 'no cmd.exe metacharacters in the prompt');
    assert.equal(A.launchFor('win32', 'C:\\a"b', 'claude', prompt), null, 'a quote in the folder');
    assert.equal(A.launchFor('win32', 'C:\\%PATH%', 'claude', prompt), null, 'a percent sign in the folder');
    assert.equal(A.launchFor('win32', dir, 'claude & calc', prompt), null, 'a command name with a space or &');
    assert.equal(A.launchFor('win32', dir, 'claude', `${prompt} & calc`), null, 'a prompt with &');
    assert.equal(A.launchFor('win32', dir, 'claude', 'say "hi"'), null, 'a prompt with a quote');
    assert.equal(A.cleanReportName('003-a&b.md'), null);
    assert.equal(A.cleanReportName('003 "x".md'), null);
    assert.equal(A.cleanReportName(path.join('reports', '003-wren-atlas-2026-11-22.md')), '003-wren-atlas-2026-11-22.md');
    const mac = A.launchFor('darwin', "/Users/someone/it's here", 'claude', prompt)!;
    assert.deepEqual([mac.cmd, mac.args.slice(0, 2)], ['open', ['-a', 'Terminal']]);
    assert.ok(mac.script!.text.includes(`cd '/Users/someone/it'\\''s here' && exec 'claude' '`));
    assert.equal(A.launchFor('linux', '/opt/career-ops', 'claude', prompt), null, 'no terminal opened on other systems: the command is copied instead');
    assert.equal(A.copyCommand('win32', "C:\\it's", 'claude', 'a'), `Set-Location -LiteralPath 'C:\\it''s'; claude 'a'`);
    assert.equal(A.copyCommand('linux', "/it's", 'claude', 'a'), `cd '/it'\\''s' && claude 'a'`);
  });

  await check('"Open": a visible terminal through the opener, never the background starter; refused before step 1', async () => {
    const r = A.openInCareerOps(job.id, 'win32');
    assert.equal(r.opened, true);
    assert.equal(opened.length, 1);
    assert.ok(!opened[0].args.join(' ').includes('greenhouse.io'), 'the posting link stays off the command line');
    assert.match(opened[0].args[3], /stop before Submit\. I will read the form and submit it myself\./);
    const linux = A.openInCareerOps(job.id, 'linux');
    assert.equal(linux.opened, false);
    assert.match(linux.command, /^cd '.+' && claude 'Use career-ops in apply mode/);
    const fresh = readyJob(`https://jobs.ashbyhq.com/copperbeam/${crypto.randomUUID()}`, 'Copperbeam Studio', 'UI Engineer');
    const res = await app.inject({ method: 'POST', url: `/api/careerops/apply/${fresh.id}/open` });
    assert.equal(res.statusCode, 409);
    assert.match(JSON.parse(res.body).message, /Draft the answers with career-ops first/);
  });

  section('C2 career-ops apply: the outcome');

  await check('nothing submits: the job is still waiting, and career-ops\'s files are untouched by this app', () => {
    assert.equal(pipelineState(job.id)?.state, 'needs_you');
    assert.equal(get<{ status: string }>('SELECT status FROM applications WHERE id = ?', job.appId)?.status, 'needs_you');
    assert.deepEqual(snapshot(), before);
  });

  await check("career-ops's tracker saying Applied moves the job to Sent, like \"I've applied\", on the next read", () => {
    fs.writeFileSync(tracker, fs.readFileSync(tracker, 'utf8').replace('| 4.4/5 | Evaluated |', '| 4.4/5 | Applied |'));
    CO.importReviews();
    assert.equal(pipelineState(job.id)?.state, 'submitted');
    assert.equal(get<{ status: string }>('SELECT status FROM applications WHERE id = ?', job.appId)?.status, 'sent');
    assert.equal(get<{ stage: string }>('SELECT stage FROM jobs WHERE id = ?', job.id)?.stage, 'applied');
    const step = get<{ detail: string }>("SELECT detail FROM campaign_steps WHERE job_id = ? AND step = 'submitted'", job.id);
    assert.match(step?.detail ?? '', /"channel":"by_hand".*"via":"career-ops"/, 'counted as a by-hand send, like the button');
    assert.equal(A.applyView(job.id).applied?.status, 'Applied');
    const rows = F.parseTracker(fs.readFileSync(tracker, 'utf8'));
    assert.deepEqual(rows.map((r) => [r.report, r.status, r.sent]), [
      [1, 'Evaluated', false],
      [3, 'Applied', true],
    ]);
    assert.equal(F.parseTracker('| # | Company | Status | Report |\n|---|---|---|---|\n| 9 | X | **enviada** | [009](reports/009-x.md) |')[0].sent, true, 'an Applied alias from states.yml');
  });

  await check('or the report saying **State:** submitted, noticed when the panel opens', () => {
    const j2 = readyJob(`https://job-boards.greenhouse.io/wrenatlas/jobs/${crypto.randomInt(5_000_000, 9_000_000)}`, 'Wren Atlas', 'Design Engineer');
    const rep = path.join(folder, 'reports', '004-wren-atlas-2026-11-23.md');
    fs.writeFileSync(rep, fs.readFileSync(report3, 'utf8').replace('**State:** filled', '**State:** submitted'));
    run('INSERT INTO career_ops_reviews (job_id, report_path, reviewed_at) VALUES (?, ?, ?)', j2.id, rep, now());
    const v = A.applyView(j2.id);
    assert.deepEqual([v.applied?.from, v.applied?.moved], ['report', true]);
    assert.equal(pipelineState(j2.id)?.state, 'submitted');
    fs.rmSync(rep);
  });

  await check('with the integration off, nothing starts', async () => {
    off();
    const j3 = readyJob(`https://job-boards.greenhouse.io/wrenatlas/jobs/${crypto.randomInt(5_000_000, 9_000_000)}`);
    const r = await app.inject({ method: 'POST', url: `/api/careerops/apply/${j3.id}/draft` });
    assert.equal(r.statusCode, 409);
    assert.equal(A.applyView(j3.id).on, false);
  });

  CO.setSpawner(null);
  A.setDraftSpawner(null);
  A.setOpener(null);
  off();
  run('DELETE FROM career_ops_reviews');
  run('DELETE FROM career_ops_apply');
  await app.close();
}

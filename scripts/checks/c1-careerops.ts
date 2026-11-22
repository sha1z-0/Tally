import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Harness } from '../lib/harness.ts';

/**
 * Part C: works with career-ops. A stand-in career-ops folder (fixtures/careerops, made up) is copied into the sandbox,
 * so nothing here installs, runs or reads a real career-ops. Covers the tolerant readers, the Check, the inbox as a
 * source, the company import, the review export and run (with a fake process starter), and the report import.
 */
export default async function c1CareerOps({ check, section }: Harness) {
  const { ROOT, DATA_DIR } = await import('../../server/config.ts');
  const { run, get, now } = await import('../../server/db.ts');
  const { AppError } = await import('../../server/errors.ts');
  const F = await import('../../server/careerops/files.ts');
  const CO = await import('../../server/careerops/index.ts');
  const { careerops } = await import('../../server/sources/careerops.ts');
  const { findByName } = await import('../../server/scout/registry.ts');
  const { transition } = await import('../../server/campaign/pipeline.ts');
  const { setLane } = await import('../../server/campaign/lanes.ts');
  const { careerOpsRoutes } = await import('../../server/careerops/routes.ts');
  const { default: Fastify } = await import('fastify');

  const folder = path.join(DATA_DIR, `careerops-${crypto.randomBytes(3).toString('hex')}`);
  fs.cpSync(path.join(ROOT, 'fixtures', 'careerops'), folder, { recursive: true });
  const hash = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  const ownInbox = path.join(folder, 'data', 'pipeline.md');
  const ownBefore = hash(ownInbox);
  const on = (over: Partial<import('../../server/careerops/index.ts').CareerOpsSettings> = {}) => CO.saveCareerOpsSettings({ enabled: true, folder, dataFolder: '', cli: 'claude', dailyReviews: 5, ...over });
  const off = () => CO.saveCareerOpsSettings({ enabled: false, folder: '', dataFolder: '' });
  off();

  const app = Fastify();
  app.setErrorHandler((err: Error, _req, reply) => {
    if (err instanceof AppError) return reply.status(err.status).send({ error: err.code, message: err.message });
    return reply.status((err as { statusCode?: number }).statusCode ?? 500).send({ error: 'X', message: err.message });
  });
  await app.register(careerOpsRoutes);
  await app.ready();

  section('C1 career-ops: reading its files');

  await check('the inbox: pending links with their cells, nothing from Processed, no junk', () => {
    const items = F.readInbox(ownInbox);
    assert.equal(items.length, 3);
    assert.deepEqual(
      { url: items[0].url, company: items[0].company, title: items[0].title, location: items[0].location, pay: items[0].compensation, posted: items[0].extra.posted, note: items[0].extra.note },
      { url: 'https://jobs.quillstone.example.com/roles/platform-engineer-42', company: 'Quillstone Analytics', title: 'Platform Engineer', location: 'Remote (EU)', pay: '60k-75k EUR', posted: '2026-11-19', note: 'small data team' },
    );
    assert.equal(items[1].company, null, 'a bare link has no company');
    assert.ok(!items.some((i) => i.url.includes('oldmill')));
    assert.deepEqual(F.parseInbox('- [ ] https://a.example.com/1\n- [ ] https://a.example.com/1'), [{ url: 'https://a.example.com/1', company: null, title: null, location: null, compensation: null, extra: {} }], 'duplicates once');
  });

  await check('portals.yml: tracked companies in flow and block form; comments and other lists ignored', () => {
    const list = F.parsePortals(fs.readFileSync(path.join(folder, 'portals.yml'), 'utf8'));
    assert.deepEqual(list.map((c) => [c.name, c.enabled]), [
      ['Harrowmede Health', true],
      ['Lanternfish Labs', true],
      ['Copperbeam Studio', true],
      ['Dormant Works', false],
    ]);
    assert.equal(list[2].careersUrl, 'https://copperbeam.example.com/careers', 'quotes and a trailing comment removed');
  });

  await check('a report: company, role, link, score out of 5, legitimacy, verdict and the outreach note', () => {
    const file = path.join(folder, 'reports', '001-quillstone-analytics-2026-11-20.md');
    const r = F.parseReport(fs.readFileSync(file, 'utf8'), file);
    assert.equal(r.company, 'Quillstone Analytics');
    assert.equal(r.role, 'Platform Engineer');
    assert.equal(r.score, 4.3);
    assert.equal(r.legitimacy, 'High Confidence');
    assert.equal(r.decision, 'Apply');
    assert.match(r.summary ?? '', /^A close fit/);
    assert.match(r.contactNote ?? '', /^Hi Mira/);
    assert.ok((r.contactNote ?? '').length <= 300);
    assert.equal(F.normUrl(r.url!), 'jobs.quillstone.example.com/roles/platform-engineer-42', 'tracking parameters do not stop a match');
    const odd = F.parseReport('Some text with no header at all.', 'x.md');
    assert.deepEqual([odd.score, odd.url, odd.company], [null, null, null], 'an unreadable report gives empty fields, not an error');
  });

  section('C1 career-ops: the check, the source and the companies');

  await check('Check: finds the install, its version, inbox, companies and reports; says what is missing', () => {
    const c = CO.checkCareerOps({ ...on(), enabled: true }, () => true);
    assert.equal(c.ok, true, c.problems.join(' '));
    assert.equal(c.version, '1.40.0');
    assert.equal(c.inbox?.pending, 3);
    assert.equal(c.portals?.companies, 3);
    assert.equal(c.reports, 2);
    assert.equal(c.hasCv, false);
    const noCli = CO.checkCareerOps(CO.careerOpsSettings(), () => false);
    assert.ok(noCli.problems.some((p) => /"claude" command was not found/.test(p)));
    const wrong = CO.checkCareerOps({ ...CO.careerOpsSettings(), folder: path.join(folder, 'nope') }, () => true);
    assert.equal(wrong.ok, false);
    assert.match(wrong.problems[0], /does not exist/);
  });

  await check('the inbox as a source: off gives nothing; on gives the full rows and offers every link to the registry', async () => {
    off();
    const ctx = (seen: string[]) => ({ keywords: [], categories: [], boards: { greenhouse: [], lever: [], ashby: [] }, maxAgeDays: 30, log: () => undefined, discover: (u: string[]) => void seen.push(...u) });
    assert.deepEqual(await careerops.run(ctx([])), []);
    on();
    const seen: string[] = [];
    const jobs = await careerops.run(ctx(seen));
    assert.equal(jobs.length, 1);
    assert.deepEqual([jobs[0].source, jobs[0].company, jobs[0].title, jobs[0].remote, jobs[0].postedAt], ['careerops', 'Quillstone Analytics', 'Platform Engineer', true, '2026-11-19']);
    assert.equal(seen.length, 3);
    assert.equal(hash(ownInbox), ownBefore, 'the owner\'s inbox is never changed');
  });

  await check('company import: enabled companies join the registry once, with their careers system when known', () => {
    on();
    const r = CO.importCompanies();
    assert.deepEqual([r.added, r.disabled, r.total], [3, 1, 4]);
    assert.equal(findByName('Harrowmede Health')?.ats, 'greenhouse');
    assert.equal(findByName('Lanternfish Labs')?.ats, 'lever');
    assert.ok(findByName('Copperbeam Studio'));
    assert.equal(findByName('Dormant Works'), null);
    const again = CO.importCompanies();
    assert.deepEqual([again.added, again.skipped], [0, 3]);
  });

  section('C2 career-ops: reviews');

  /** A by-hand job pointing at the made-up Quillstone posting. */
  const handJob = (url: string) => {
    const id = `c1-${crypto.randomBytes(3).toString('hex')}`;
    run(
      `INSERT INTO jobs (id, fingerprint, source, url, title, company, location, category, found_at, updated_at) VALUES (?, ?, 'test', ?, 'Platform Engineer', 'Quillstone Analytics', 'Remote', 'data_ai', ?, ?)`,
      id,
      id,
      url,
      now(),
      now(),
    );
    transition(id, 'found');
    transition(id, 'filtered');
    transition(id, 'scored');
    transition(id, 'selected');
    setLane(id, 'hand', { by: 'pick' });
    return id;
  };

  const calls: { cmd: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; input: string; onExit: (code: number | null, out: string) => void }[] = [];
  CO.setSpawner((cmd, args, opts) => void calls.push({ cmd, args, ...opts }));

  await check('a review run: the lane inbox is written beside, never over, the owner\'s; the tool is asked for evaluation only', () => {
    on({ dailyReviews: 5 });
    run('DELETE FROM career_ops_reviews');
    const jobId = handJob('https://jobs.quillstone.example.com/roles/platform-engineer-42');
    const plan = CO.reviewPlan();
    assert.ok(plan.jobs.some((j) => j.jobId === jobId));
    assert.match(plan.estimate, /at least about 25,000 tokens on your own claude account/);
    const r = CO.startReviews();
    assert.equal(r.started, true);
    const lane = fs.readFileSync(path.join(folder, F.LANE_INBOX), 'utf8');
    assert.match(lane, /## Pending\n\n- \[ \] https:\/\/jobs\.quillstone\.example\.com\/roles\/platform-engineer-42 \| Quillstone Analytics \| Platform Engineer/);
    assert.equal(hash(ownInbox), ownBefore);
    assert.equal(calls.length, 1);
    assert.deepEqual([calls[0].cmd, calls[0].args, calls[0].cwd, calls[0].env.CAREER_OPS_PIPELINE], ['claude', ['-p'], folder, F.LANE_INBOX]);
    assert.match(calls[0].input, /evaluation-only mode \(oferta\).*Do not generate a CV, a PDF or a cover letter/);
    assert.equal(CO.runStatus().running, true);
    assert.throws(() => CO.startReviews(), /already going/);
  });

  await check('when the tool exits, its reports are read and matched to jobs by link', () => {
    calls[0].onExit(0, 'done');
    assert.equal(CO.runStatus().running, false);
    assert.equal(CO.runStatus().exitCode, 0);
    const jobId = get<{ job_id: string }>("SELECT job_id FROM career_ops_reviews WHERE report_path LIKE '%001-quillstone%'")?.job_id;
    assert.ok(jobId);
    const d = CO.deepReview(jobId!)!;
    assert.deepEqual([d.score, d.legitimacy, d.decision, d.version], [4.3, 'High Confidence', 'Apply', '1.40.0']);
    assert.match(d.contactNote ?? '', /^Hi Mira/);
    const again = CO.importReviews();
    assert.equal(again.unmatched >= 1, true, 'a report for a job not here is left alone');
  });

  await check('the daily limit holds, and the full report is served only from inside the career-ops folder', async () => {
    on({ dailyReviews: 1 });
    handJob(`https://jobs.quillstone.example.com/roles/other-${crypto.randomBytes(2).toString('hex')}`);
    const r = CO.startReviews();
    assert.equal(r.started, false);
    assert.match(r.message, /limit of 1 reviews is used/);
    const jobId = get<{ job_id: string }>("SELECT job_id FROM career_ops_reviews WHERE report_path LIKE '%001-quillstone%'")!.job_id;
    const ok = await app.inject({ method: 'GET', url: `/api/careerops/reviews/${jobId}/report` });
    assert.equal(ok.statusCode, 200);
    assert.match(ok.body, /^# Evaluation: Quillstone Analytics/);
    run('UPDATE career_ops_reviews SET report_path = ? WHERE job_id = ?', path.join(ROOT, 'package.json'), jobId);
    assert.equal((await app.inject({ method: 'GET', url: `/api/careerops/reviews/${jobId}/report` })).statusCode, 403);
  });

  await check('"Write the list" exports without starting anything, for the owner to run career-ops themselves', () => {
    on({ dailyReviews: 0 });
    const before = calls.length;
    const r = CO.exportForReview();
    assert.ok(r.jobs >= 1, 'not held back by the daily limit: the owner runs it on their own account');
    assert.ok(fs.readFileSync(path.join(folder, F.LANE_INBOX), 'utf8').includes('## Pending'));
    assert.equal(calls.length, before, 'nothing was started');
    assert.equal(hash(ownInbox), ownBefore);
  });

  section('C3 career-ops: what the screens read');

  await check('Applications rows carry the career-ops score, and the shell says whether the integration is on', async () => {
    on();
    const { applicationsTable } = await import('../../server/routes/applist.ts');
    // (The check above repointed this review's file; it is the one scored 4.3.)
    const jobId = get<{ job_id: string }>('SELECT job_id FROM career_ops_reviews WHERE score = 4.3')!.job_id;
    const rows = applicationsTable({ view: 'hand', q: 'Quillstone', limit: 50, offset: 0 }).rows;
    assert.equal(rows.find((r) => r.jobId === jobId)?.deepScore, 4.3);
    const { careerOpsOn } = CO;
    assert.equal(careerOpsOn(), true);
    off();
    assert.equal(careerOpsOn(), false);
  });

  await check('with the integration off, nothing can be started', async () => {
    off();
    const r = await app.inject({ method: 'POST', url: '/api/careerops/reviews', payload: {} });
    assert.equal(r.statusCode, 409);
    const s = JSON.parse((await app.inject({ method: 'GET', url: '/api/careerops' })).body) as { settings: { enabled: boolean }; check: unknown };
    assert.equal(s.settings.enabled, false);
    assert.equal(s.check, null);
  });

  CO.setSpawner(null);
  off();
  run('DELETE FROM career_ops_reviews');
  await app.close();
}

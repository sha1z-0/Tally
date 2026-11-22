import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Harness } from '../lib/harness.ts';

/**
 * Part B1, lanes by grade: the campaign settings and their defaults, the hard filter and the matcher keeping jobs the
 * bot can't reach when they grade into the by-hand lane, lane assignment at selection, the worker stopping before
 * Submit for by-hand jobs, the owner's lane switch and "I've applied". The first section proves a campaign with lanes
 * off (every campaign saved before Part B) behaves exactly as before. Made-up companies only; no network, no browser.
 */
export default async function b1Lanes({ check, section }: Harness) {
  const { run, get, all, now: dbNow } = await import('../../server/db.ts');
  const { DATA_DIR } = await import('../../server/config.ts');
  const { AppError } = await import('../../server/errors.ts');
  const { CampaignConfigSchema } = await import('../../server/contracts/campaign.ts');
  const C = await import('../../server/campaign/campaigns.ts');
  const { transition, pipelineState } = await import('../../server/campaign/pipeline.ts');
  const { inHandLane, setLane, laneOf, switchLane, READY_PREFIX } = await import('../../server/campaign/lanes.ts');
  const { stepsForJob } = await import('../../server/campaign/journal.ts');
  const { planSelection, applySelection } = await import('../../server/match/select.ts');
  const { hardFilter, buildFilterContext } = await import('../../server/match/filters.ts');
  const { finalise } = await import('../../server/match/engine.ts');
  const { FIXTURE_ASSESSMENTS, FIXTURE_JOBS, FIXTURE_NOW, TEST_PROFILE, TEST_V1_PROFILE } = await import('../../server/match/fixtures.ts');
  const { applyOne } = await import('../../server/campaign/worker.ts');
  const { FakeClock } = await import('../../server/campaign/clock.ts');
  const { refilterCampaign } = await import('../../server/campaign/refilter.ts');
  const { applicationRoutes } = await import('../../server/routes/applications.ts');
  const { campaignRoutes } = await import('../../server/campaign/routes.ts');
  const { default: Fastify } = await import('fastify');
  type CampaignConfig = import('../../server/contracts/campaign.ts').CampaignConfig;
  type EngineDeps = import('../../server/campaign/deps.ts').EngineDeps;
  type FillOptions = import('../../server/contracts/forms.ts').FillOptions;
  type FillOutcome = import('../../server/contracts/forms.ts').FillOutcome;
  type ApplicationPacket = import('../../server/contracts/writer.ts').ApplicationPacket;
  type Grade = import('../../server/match/scoring.ts').Grade;

  const HOUR = 3_600_000;
  const T0 = Date.now();
  let seq = 0;
  const uid = (p: string) => `${p}-${++seq}-${Math.random().toString(36).slice(2, 7)}`;
  const ROZEE = (id: string) => `https://www.rozee.pk/job/${id}`;

  const cfg = (over: Partial<CampaignConfig> = {}): Record<string, unknown> => ({
    startsAt: new Date(T0 - HOUR).toISOString(),
    endsAt: new Date(T0 + 30 * 24 * HOUR).toISOString(),
    roles: ['Full-Stack Developer'],
    categories: ['web'],
    locations: ['Remote'],
    remoteOnly: false,
    stretchLevel: 'balanced',
    minScore: 60,
    dailyCap: 10,
    companyCooldownDays: 30,
    activeHours: { tz: 'UTC', start: '00:00', end: '23:59' },
    pacingMinutes: { min: 1, max: 2 },
    budgetUsd: 0,
    dryRunDays: 0,
    channels: { email: true, forms: true, agent: true },
    sources: {},
    ...over,
  });

  /** A scored job with a stored match (grade from the score, as gradeFor does). */
  function mkJob(over: { score?: number; url?: string; email?: string | null; company?: string } = {}) {
    const id = uid('b1job');
    const score = over.score ?? 70;
    const grade: Grade = score >= 88 ? 'S' : score >= 78 ? 'A' : score >= 65 ? 'B' : score >= 50 ? 'C' : 'D';
    const ts = dbNow();
    run(
      `INSERT INTO jobs (id, fingerprint, source, url, title, company, location, category, found_at, updated_at, posted_at, apply_email, match, ai_score)
       VALUES (?, ?, 'test', ?, 'Full-Stack Developer', ?, 'Remote', 'web', ?, ?, ?, ?, ?, ?)`,
      id,
      id,
      over.url ?? `https://boards.example.com/${id}`,
      over.company ?? `Lanes Co ${id}`,
      ts,
      ts,
      ts,
      over.email ?? null,
      JSON.stringify({ screenPassScore: score, grade, stretch: { blockers: [], unmetImportant: 0 }, explain: { breakdown: { caps: [] } } }),
      score,
    );
    return id;
  }

  function toScored(jobId: string, campaignId: string) {
    transition(jobId, 'found', { campaignId });
    transition(jobId, 'filtered');
    transition(jobId, 'scored');
  }

  function packetFor(jobId: string, appId: string): ApplicationPacket {
    const file = path.join(DATA_DIR, `${appId}.pdf`);
    fs.writeFileSync(file, '%PDF-1.4 test');
    return {
      applicationId: appId,
      jobId,
      cvPdfPath: file,
      letterPdfPath: file,
      subject: 'Application: Full-Stack Developer',
      coverLetter: 'Dear team, I build things.',
      shortAnswers: {},
      outreach: '',
      followUp: '',
      quality: {
        critic: { score: 8, scores: { specificity: 8, evidence: 8, voice: 8, clarity: 8, ask: 8, aiTells: 8 }, demands: [] },
        lint: { pass: true, checks: [] },
        truth: { pass: true, issues: [] },
      },
    };
  }

  const outcome = (status: FillOutcome["status"], verified: boolean, reason: string = status): FillOutcome => ({
    status,
    reason,
    shotPath: null,
    shots: [],
    answers: [],
    verified,
    unknownQuestions: [],
    fieldLog: [],
    ats: null,
    via: 'generic',
    recipeId: null,
    url: null,
  });

  interface Ledger {
    writes: number;
    fills: FillOptions[];
    emails: number;
  }

  function worker(opts: { emailReady?: boolean; fill?: (o: FillOptions) => FillOutcome; styleNotes?: boolean } = {}) {
    const L: Ledger = { writes: 0, fills: [], emails: 0 };
    const clock = new FakeClock(T0);
    const deps = {
      clock,
      write: async (jobId: string) => {
        L.writes++;
        const appId = uid(`app-${jobId}`);
        run("INSERT INTO applications (id, job_id, status, created_at, updated_at) VALUES (?, ?, 'draft', ?, ?)", appId, jobId, dbNow(), dbNow());
        const p = packetFor(jobId, appId);
        // A by-hand letter kept with style notes (Part B2).
        if (opts.styleNotes) p.quality.lint = { pass: false, checks: [{ id: 'sentence_spread', pass: false, value: '0.2', target: '0.35' }] };
        return p;
      },
      fill: async (_p: ApplicationPacket, o: FillOptions) => {
        L.fills.push(o);
        return opts.fill ? opts.fill(o) : o.submit ? outcome('submitted', true, 'Thanks for applying') : outcome('rehearsed', true, 'Filled and verified');
      },
      sendEmail: async () => {
        L.emails++;
        return 'msg-1';
      },
      emailReady: () => !!opts.emailReady,
    } as unknown as EngineDeps;
    const breaches: string[] = [];
    const ctx = {
      deps,
      live: true,
      signal: new AbortController().signal,
      maxAttempts: 3,
      say: () => undefined,
      unavailable: () => undefined,
      breach: async (_c: unknown, m: string) => void breaches.push(m),
      budget: async () => undefined,
      setStep: () => undefined,
    };
    return { L, ctx, breaches };
  }

  const appFor = (jobId: string) => get<{ id: string; status: string; lane: string | null; reason: string | null }>('SELECT id, status, lane, reason FROM applications WHERE job_id = ? ORDER BY created_at DESC LIMIT 1', jobId);

  const app = Fastify();
  app.setErrorHandler((err: Error, _req, reply) => {
    if (err instanceof AppError) return reply.status(err.status).send({ error: err.code, message: err.message });
    return reply.status((err as { statusCode?: number }).statusCode ?? 500).send({ error: 'X', message: err.message });
  });
  await app.register(applicationRoutes);
  await app.register(campaignRoutes);
  await app.ready();

  // ── Settings ──────────────────────────────────────────────────────────────
  section('B1 lanes: settings and defaults');

  await check('a campaign saved before lanes existed reads as lanes off, with a 48-hour clock', () => {
    const old = CampaignConfigSchema.parse(cfg());
    assert.equal(old.byHandFrom, 'off');
    assert.equal(old.byHandHours, 48);
  });

  await check('a new campaign starts at A; an explicit choice and the /api/hunt shim keep theirs', () => {
    assert.equal(C.createCampaign({ name: uid('New'), config: cfg() }).config.byHandFrom, 'A');
    assert.equal(C.createCampaign({ name: uid('Off'), config: cfg({ byHandFrom: 'off' }) }).config.byHandFrom, 'off');
    assert.equal(C.createCampaign({ name: uid('S'), config: cfg({ byHandFrom: 'S', byHandHours: 0 }) }).config.byHandHours, 0);
    assert.equal(C.createCampaign({ name: uid('Shim'), config: cfg() }, { compat: true }).config.byHandFrom, 'off');
    assert.throws(() => C.createCampaign({ name: uid('Bad'), config: cfg({ byHandFrom: 'C' as never }) }), /byHandFrom/);
  });

  await check('updating an old campaign leaves it off until the owner changes it', () => {
    const c = C.createCampaign({ name: uid('Old'), config: cfg({ byHandFrom: 'off' }) });
    assert.equal(C.updateCampaign(c.id, { config: { dailyCap: 5 } }).config.byHandFrom, 'off');
    assert.equal(C.updateCampaign(c.id, { config: { byHandFrom: 'B' } }).config.byHandFrom, 'B');
  });

  await check('the cut-off: S takes S, A takes S and A, B takes S to B, off takes nothing', () => {
    const grades: Grade[] = ['S', 'A', 'B', 'C', 'D', 'F'];
    const take = (from: CampaignConfig['byHandFrom']) => grades.filter((g) => inHandLane(g, { byHandFrom: from })).join('');
    assert.equal(take('S'), 'S');
    assert.equal(take('A'), 'SA');
    assert.equal(take('B'), 'SAB');
    assert.equal(take('off'), '');
    assert.equal(inHandLane(null, { byHandFrom: 'A' }), false);
  });

  // ── Matcher ───────────────────────────────────────────────────────────────
  section('B1 lanes: jobs the bot cannot reach');

  const fctx = (byHandFrom: CampaignConfig['byHandFrom']) =>
    buildFilterContext({ locations: [], remoteOnly: false, categories: [], companyCooldownDays: 0, maxAgeDays: 60, byHandFrom }, TEST_PROFILE, FIXTURE_NOW);

  await check('lanes off: the hard filter still drops an unreachable job before scoring (as before)', () => {
    const j = { ...FIXTURE_JOBS.inflated, id: uid('flt'), url: ROZEE('a'), applyUrl: null, applyEmail: null };
    const v = hardFilter(j, fctx('off'));
    assert.equal(v.pass, false);
    assert.equal(v.code, 'unreachable');
  });

  await check('lanes on: the same job passes the hard filter so it gets a score', () => {
    const j = { ...FIXTURE_JOBS.inflated, id: uid('flt'), url: ROZEE('b'), applyUrl: null, applyEmail: null };
    assert.equal(hardFilter(j, fctx('A')).pass, true);
    // An email on the posting is a route: nothing changes for it.
    assert.equal(hardFilter({ ...j, applyEmail: 'jobs@example.com' }, fctx('off')).pass, true);
  });

  await check('after scoring, an unreachable job is kept only if it grades into the by-hand lane', () => {
    const common = { similarity: 50, preRank: 60, profile: TEST_PROFILE, now: FIXTURE_NOW, campaignId: null, task: 'match', embedModel: null, signals: new Set<string>(), pipelineOn: true };
    let kept = 0;
    let dropped = 0;
    for (const key of Object.keys(FIXTURE_JOBS) as (keyof typeof FIXTURE_JOBS)[]) {
      const j = { ...FIXTURE_JOBS[key], url: ROZEE(key), applyUrl: null, applyEmail: null };
      for (const from of ['S', 'A', 'B'] as const) {
        const m = finalise(j, FIXTURE_ASSESSMENTS[key], { ...common, cfg: { stretchLevel: 'balanced', minScore: 0, byHandFrom: from } });
        if (m.stretch.blockers.length) continue;
        if (inHandLane(m.grade, { byHandFrom: from })) {
          kept++;
          assert.equal(m.decision, 'scored', `${key} at ${m.grade} with cut-off ${from}`);
        } else {
          dropped++;
          assert.equal(m.decision, 'skipped');
          assert.match(m.reason, /bot check/);
          assert.equal(m.explain.filter?.code, 'unreachable', 'stored as a filter skip so a later change can reopen it');
        }
      }
    }
    assert.ok(kept > 0 && dropped > 0, `both branches exercised (kept ${kept}, dropped ${dropped})`);
  });

  await check('a by-hand grade is kept even below the campaign minimum; a lower grade is not', () => {
    const common = { similarity: 50, preRank: 60, profile: TEST_PROFILE, now: FIXTURE_NOW, campaignId: null, task: 'match', embedModel: null, signals: new Set<string>(), pipelineOn: true };
    for (const key of Object.keys(FIXTURE_JOBS) as (keyof typeof FIXTURE_JOBS)[]) {
      const m = finalise(FIXTURE_JOBS[key], FIXTURE_ASSESSMENTS[key], { ...common, cfg: { stretchLevel: 'balanced', minScore: 100, byHandFrom: 'B' } });
      if (m.stretch.blockers.length) continue;
      assert.equal(m.decision, inHandLane(m.grade, { byHandFrom: 'B' }) ? 'scored' : 'skipped', `${key} at ${m.grade}`);
      const off = finalise(FIXTURE_JOBS[key], FIXTURE_ASSESSMENTS[key], { ...common, cfg: { stretchLevel: 'balanced', minScore: 100 } });
      assert.equal(off.decision, 'skipped', 'lanes off: the minimum decides, as before');
    }
  });

  // ── Selection ─────────────────────────────────────────────────────────────
  section('B1 lanes: selection');

  await check('an old campaign (lanes off) picks exactly as before and sets no lane', () => {
    const c = C.createCampaign({ name: uid('OldSel'), config: cfg({ byHandFrom: 'off' }) });
    const a = mkJob({ score: 82 });
    const b = mkJob({ score: 70 });
    const low = mkJob({ score: 55 });
    for (const id of [a, b, low]) toScored(id, c.id);
    const plan = planSelection(c.config, c.id, 5);
    const mine = (xs: { jobId: string }[]) => xs.map((x) => x.jobId).filter((id) => [a, b, low].includes(id));
    assert.deepEqual(mine(plan.chosen), [a, b]);
    assert.deepEqual(mine(plan.skipped), [low]);
    assert.ok(plan.chosen.every((p) => p.lane === undefined));
    applySelection({ chosen: plan.chosen.filter((p) => [a, b].includes(p.jobId)), held: [], skipped: [] }, c.id);
    assert.equal(pipelineState(a)?.lane, null);
    assert.equal(stepsForJob(a).filter((s) => s.step === 'lane').length, 0);
  });

  await check('lanes on: A and S go by hand, B applies itself, an unreachable B is set aside', () => {
    const c = C.createCampaign({ name: uid('Lanes'), config: cfg({ byHandFrom: 'A', minScore: 60 }) });
    const top = mkJob({ score: 90 });
    const aOff = mkJob({ score: 80, url: ROZEE('x') });
    const b = mkJob({ score: 70 });
    const bOff = mkJob({ score: 70, url: ROZEE('y') });
    for (const id of [top, aOff, b, bOff]) toScored(id, c.id);
    const plan = planSelection(c.config, c.id, 10);
    const lane = new Map(plan.chosen.map((p) => [p.jobId, p.lane]));
    assert.equal(lane.get(top), 'hand');
    assert.equal(lane.get(aOff), 'hand', 'the job the bot cannot reach is the one the lane rescues');
    assert.equal(lane.get(b), 'auto');
    assert.ok(!lane.has(bOff));
    assert.match(plan.skipped.find((s) => s.jobId === bOff)?.reason ?? '', /bot check.*below the by-hand lane/);
    applySelection(plan, c.id);
    assert.equal(laneOf(top), 'hand');
    assert.equal(laneOf(b), 'auto');
    assert.ok(pipelineState(top)?.laneAt, 'the by-hand clock starts at the pick');
    assert.equal(stepsForJob(top).find((s) => s.step === 'lane')?.detail.by, 'pick');
  });

  await check('lanes on: a by-hand grade is picked even when the minimum is above it', () => {
    const c = C.createCampaign({ name: uid('HighMin'), config: cfg({ byHandFrom: 'A', minScore: 85 }) });
    const a = mkJob({ score: 80 });
    const b = mkJob({ score: 72 });
    for (const id of [a, b]) toScored(id, c.id);
    const plan = planSelection(c.config, c.id, 10);
    assert.equal(plan.chosen.find((p) => p.jobId === a)?.lane, 'hand');
    assert.ok(plan.skipped.some((s) => s.jobId === b));
  });

  // ── Worker ────────────────────────────────────────────────────────────────
  section('B1 lanes: the worker never submits a by-hand job');

  async function queued(over: Parameters<typeof mkJob>[0], campaignCfg: Partial<CampaignConfig>, lane: 'auto' | 'hand' | null) {
    const c = C.createCampaign({ name: uid('Work'), config: cfg(campaignCfg) });
    const id = mkJob(over);
    toScored(id, c.id);
    transition(id, 'selected', { campaignId: c.id, reason: 'test pick' });
    if (lane) setLane(id, lane, { by: 'pick', campaignId: c.id });
    return { c, id };
  }

  await check('by hand with a form: filled with submit off, then waits for the owner', async () => {
    const { c, id } = await queued({ score: 85 }, { byHandFrom: 'A' }, 'hand');
    const w = worker();
    await applyOne(w.ctx, { jobId: id, campaign: c });
    assert.equal(w.L.fills.length, 1);
    assert.equal(w.L.fills[0].submit, false);
    assert.equal(w.L.fills[0].onUnknown, 'needs_you', 'unknown questions are left for the owner, never a skip');
    assert.equal(pipelineState(id)?.state, 'needs_you');
    const reason = get<{ reason: string }>("SELECT reason FROM pipeline_log WHERE job_id = ? AND to_state = 'needs_you' ORDER BY id DESC LIMIT 1", id)?.reason ?? '';
    assert.ok(reason.startsWith(READY_PREFIX), reason);
    assert.match(reason, /press Submit yourself/);
    assert.equal(stepsForJob(id).find((s) => s.step === 'ready')?.status, 'form');
    assert.equal(stepsForJob(id).filter((s) => s.step === 'submit_intent' || s.step === 'submitted').length, 0);
    assert.equal(appFor(id)?.lane, 'hand');
    assert.equal(w.breaches.length, 0);
  });

  await check('by hand on a site the bot cannot open: written, no fill, a ready-to-paste stop', async () => {
    const { c, id } = await queued({ score: 85, url: ROZEE('w') }, { byHandFrom: 'A' }, 'hand');
    const w = worker();
    await applyOne(w.ctx, { jobId: id, campaign: c });
    assert.equal(w.L.writes, 1, 'written, not set aside');
    assert.equal(w.L.fills.length, 0);
    assert.equal(pipelineState(id)?.state, 'needs_you');
    assert.equal(stepsForJob(id).find((s) => s.step === 'ready')?.status, 'paste');
  });

  await check('by hand with an email route: the letter waits for the owner, nothing is emailed', async () => {
    const { c, id } = await queued({ score: 85, email: 'jobs@lanes.example.com' }, { byHandFrom: 'A' }, 'hand');
    const w = worker({ emailReady: true });
    await applyOne(w.ctx, { jobId: id, campaign: c });
    assert.equal(w.L.emails, 0);
    assert.equal(pipelineState(id)?.state, 'needs_you');
    assert.equal(stepsForJob(id).find((s) => s.step === 'ready')?.status, 'email');
  });

  await check('by hand when the form does not fill: still ready, as paste; a closed posting is set aside', async () => {
    const { c, id } = await queued({ score: 85 }, { byHandFrom: 'A' }, 'hand');
    const w = worker({ fill: () => outcome('failed', false, 'the page did not load') });
    await applyOne(w.ctx, { jobId: id, campaign: c });
    assert.equal(pipelineState(id)?.state, 'needs_you');
    assert.equal(stepsForJob(id).find((s) => s.step === 'ready')?.status, 'paste');

    const closed = await queued({ score: 85 }, { byHandFrom: 'A' }, 'hand');
    const w2 = worker();
    (w2.ctx.deps as { postingOpen?: unknown }).postingOpen = async () => 'closed';
    await applyOne(w2.ctx, { jobId: closed.id, campaign: closed.c });
    assert.equal(pipelineState(closed.id)?.state, 'skipped');
    assert.equal(w2.L.writes, 0);
  });

  await check('the auto lane in a lanes campaign submits as before', async () => {
    const { c, id } = await queued({ score: 70 }, { byHandFrom: 'A' }, 'auto');
    const w = worker();
    await applyOne(w.ctx, { jobId: id, campaign: c });
    assert.equal(w.L.fills[0]?.submit, true);
    assert.equal(pipelineState(id)?.state, 'submitted');
    assert.equal(appFor(id)?.lane, 'auto', 'the lane is recorded on the sent application');
  });

  await check('a letter kept only for the owner (style notes) is never sent by the bot, even after a switch to auto', async () => {
    const { c, id } = await queued({ score: 70 }, { byHandFrom: 'A' }, 'auto');
    const w = worker({ styleNotes: true });
    await applyOne(w.ctx, { jobId: id, campaign: c });
    assert.equal(w.L.fills.length, 0);
    assert.equal(w.L.emails, 0);
    assert.equal(pipelineState(id)?.state, 'needs_you');
  });

  await check('an old campaign: an unreachable job is still set aside before writing, a reachable one submits', async () => {
    const off = await queued({ score: 85, url: ROZEE('o') }, { byHandFrom: 'off' }, null);
    const w = worker();
    await applyOne(w.ctx, { jobId: off.id, campaign: off.c });
    assert.equal(w.L.writes, 0);
    assert.equal(pipelineState(off.id)?.state, 'skipped');

    const ok = await queued({ score: 85 }, { byHandFrom: 'off' }, null);
    const w2 = worker();
    await applyOne(w2.ctx, { jobId: ok.id, campaign: ok.c });
    assert.equal(pipelineState(ok.id)?.state, 'submitted');
    assert.equal(appFor(ok.id)?.lane, null, 'no lane recorded for a campaign with lanes off');
  });

  // ── The owner ─────────────────────────────────────────────────────────────
  section('B1 lanes: the lane switch and "I\'ve applied"');

  await check('"Let it apply itself" sends a ready by-hand job back to the bot\'s queue', async () => {
    const { c, id } = await queued({ score: 85 }, { byHandFrom: 'A' }, 'hand');
    await applyOne(worker().ctx, { jobId: id, campaign: c });
    const r = await app.inject({ method: 'POST', url: `/api/campaigns/jobs/${id}/lane`, payload: { lane: 'auto' } });
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(JSON.parse(r.body), { lane: 'auto', state: 'written' });
    assert.equal(stepsForJob(id).filter((s) => s.step === 'lane').at(-1)?.detail.by, 'owner');
  });

  await check('the switch refuses "apply itself" where the bot cannot reach, and anything already sent', async () => {
    const { c, id } = await queued({ score: 85, url: ROZEE('s') }, { byHandFrom: 'A' }, 'hand');
    await applyOne(worker().ctx, { jobId: id, campaign: c });
    const r = await app.inject({ method: 'POST', url: `/api/campaigns/jobs/${id}/lane`, payload: { lane: 'auto' } });
    assert.equal(r.statusCode, 409);
    assert.match(JSON.parse(r.body).message, /bot check/);
    assert.equal(laneOf(id), 'hand');

    const sent = await queued({ score: 70 }, { byHandFrom: 'A' }, 'auto');
    await applyOne(worker().ctx, { jobId: sent.id, campaign: sent.c });
    assert.throws(() => switchLane(sent.id, 'hand'), /already sent/);
  });

  await check('"I\'ll do this one" moves a queued auto job to the by-hand lane', async () => {
    const { c, id } = await queued({ score: 70 }, { byHandFrom: 'A' }, 'auto');
    assert.deepEqual(switchLane(id, 'hand'), { lane: 'hand', state: 'selected' });
    const w = worker();
    await applyOne(w.ctx, { jobId: id, campaign: c });
    assert.equal(w.L.fills[0]?.submit, false);
    assert.equal(pipelineState(id)?.state, 'needs_you');
  });

  await check('"I\'ve applied" on a by-hand job counts as sent, with its lane', async () => {
    const { c, id } = await queued({ score: 85, url: ROZEE('m') }, { byHandFrom: 'A' }, 'hand');
    await applyOne(worker().ctx, { jobId: id, campaign: c });
    const a = appFor(id)!;
    const r = await app.inject({ method: 'POST', url: `/api/applications/${a.id}/mark-applied` });
    assert.equal(r.statusCode, 200, r.body);
    assert.equal(pipelineState(id)?.state, 'submitted');
    assert.equal(appFor(id)?.status, 'sent');
    assert.equal(appFor(id)?.lane, 'hand');
    const s = stepsForJob(id).find((x) => x.step === 'submitted');
    assert.equal(s?.status, 'ok', 'counted in the daily totals and the digest');
    assert.equal(s?.detail.channel, 'by_hand');
  });

  await check('"I\'ve applied" on an old campaign\'s job records no extra step (as before)', async () => {
    const { c, id } = await queued({ score: 85 }, { byHandFrom: 'off' }, null);
    await applyOne(worker({ fill: () => outcome('needs_you', false, 'A CAPTCHA blocked the submit') }).ctx, { jobId: id, campaign: c });
    assert.equal(pipelineState(id)?.state, 'needs_you');
    const a = appFor(id)!;
    await app.inject({ method: 'POST', url: `/api/applications/${a.id}/mark-applied` });
    assert.equal(pipelineState(id)?.state, 'submitted');
    assert.equal(stepsForJob(id).filter((x) => x.step === 'submitted').length, 0);
  });

  await check('switching lanes on reopens only what can gain: unreachable skips and by-hand grades below the minimum', async () => {
    // The free filters need a candidate; run on its own, this module brings the made-up one.
    const { loadMatchProfile } = await import('../../server/match/profile.ts');
    if (!loadMatchProfile()) (await import('../../server/services/profileStore.ts')).saveProfile(TEST_V1_PROFILE);
    const c = C.createCampaign({ name: uid('Reopen'), config: cfg({ byHandFrom: 'off', minScore: 85, maxAgeDays: 30 }) });
    const mk = (score: number, reason: string, code: string | null, url?: string) => {
      const id = mkJob({ score, url });
      const grade = score >= 88 ? 'S' : score >= 78 ? 'A' : 'B';
      run('UPDATE jobs SET match = ? WHERE id = ?', JSON.stringify({ screenPassScore: score, grade, reason, explain: { filter: code ? { code, reason } : null } }), id);
      transition(id, 'found', { campaignId: c.id });
      transition(id, 'skipped', { campaignId: c.id, reason });
      return id;
    };
    const unreach = mk(0, 'filter: bot check', 'unreachable', ROZEE('r'));
    const belowA = mk(80, 'screen-pass 80 is below the campaign minimum of 85', null);
    const belowB = mk(70, 'screen-pass 70 is below the campaign minimum of 85', null);
    const scam = mk(0, 'filter: scam', 'legitimacy');
    const before = c.config;
    const after = C.updateCampaign(c.id, { config: { byHandFrom: 'A' } }).config;
    assert.equal(after.byHandFrom, 'A');
    void before;
    assert.equal(pipelineState(unreach)?.state, 'found');
    assert.equal(pipelineState(belowA)?.state, 'found');
    assert.equal(pipelineState(belowB)?.state, 'skipped', 'B is not in the lane: no re-score paid for');
    assert.equal(pipelineState(scam)?.state, 'skipped');
    // A second, unrelated save does nothing more.
    assert.deepEqual(refilterCampaign(c.id, after, after), { reopened: 0, dropped: 0, rechecked: 0 });
  });

  await check('campaign defaults offer lanes on at A with the 48-hour clock', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/campaigns/defaults' });
    const d = JSON.parse(r.body) as { config: CampaignConfig };
    assert.equal(d.config.byHandFrom, 'A');
    assert.equal(d.config.byHandHours, 48);
    void all;
  });

  // ── B3: the clock and the alert ───────────────────────────────────────────
  section('B3 lanes: the by-hand clock');
  const { expireHandJobs, readyAlert, readyJobs } = await import('../../server/campaign/handClock.ts');
  const { setSetting } = await import('../../server/db.ts');
  const { saveNotifySettings, DEFAULT_NOTIFY } = await import('../../server/notify/settings.ts');
  const H = 3_600_000;

  /** A by-hand job written and waiting for the owner. */
  async function readyHand(over: Parameters<typeof mkJob>[0], campaignCfg: Partial<CampaignConfig> = {}) {
    const q = await queued(over, { byHandFrom: 'A', ...campaignCfg }, 'hand');
    // The clock runs for running and paused campaigns (a draft has no jobs in real use).
    run("UPDATE campaigns SET status = 'paused' WHERE id = ?", q.c.id);
    await applyOne(worker().ctx, { jobId: q.id, campaign: q.c });
    assert.equal(pipelineState(q.id)?.state, 'needs_you');
    return q;
  }

  await check('before the hours run out, nothing moves', async () => {
    const { id } = await readyHand({ score: 85 });
    const r = expireHandJobs(Date.now() + 47 * H);
    assert.ok(!r.fellBack.includes(id) && !r.setAside.includes(id));
    assert.equal(laneOf(id), 'hand');
  });

  await check('after 48 hours, a job the bot can reach falls back and applies itself', async () => {
    const { c, id } = await readyHand({ score: 85 });
    const r = expireHandJobs(Date.now() + 49 * H);
    assert.ok(r.fellBack.includes(id));
    assert.equal(laneOf(id), 'auto');
    assert.equal(pipelineState(id)?.state, 'written', 'the letter it already has is reused');
    assert.equal(stepsForJob(id).filter((s) => s.step === 'lane').at(-1)?.detail.by, 'clock');
    const w = worker();
    await applyOne(w.ctx, { jobId: id, campaign: c });
    assert.equal(w.L.fills.at(-1)?.submit, true);
    assert.equal(pipelineState(id)?.state, 'submitted');
  });

  await check('a letter kept only for the owner is written again when its job falls back', async () => {
    const q = await queued({ score: 85 }, { byHandFrom: 'A' }, 'hand');
    run("UPDATE campaigns SET status = 'paused' WHERE id = ?", q.c.id);
    await applyOne(worker({ styleNotes: true }).ctx, { jobId: q.id, campaign: q.c });
    expireHandJobs(Date.now() + 49 * H);
    assert.equal(pipelineState(q.id)?.state, 'selected');
  });

  await check('after 48 hours, a job the bot cannot reach is set aside with the reason', async () => {
    const { id } = await readyHand({ score: 85, url: ROZEE('t') });
    const r = expireHandJobs(Date.now() + 49 * H);
    assert.ok(r.setAside.includes(id));
    assert.equal(pipelineState(id)?.state, 'skipped');
    assert.match(get<{ reason: string }>("SELECT reason FROM pipeline_log WHERE job_id = ? ORDER BY id DESC LIMIT 1", id)?.reason ?? '', /Not done by hand in time \(48 hours\).*bot check/);
    assert.equal(appFor(id)?.status, 'skipped', 'it leaves "needs you" everywhere');
  });

  await check('the campaign sets the hours; 0 turns the clock off', async () => {
    const short = await readyHand({ score: 85 }, { byHandHours: 6 });
    assert.ok(expireHandJobs(Date.now() + 7 * H).fellBack.includes(short.id));
    const never = await readyHand({ score: 85 }, { byHandHours: 0 });
    const r = expireHandJobs(Date.now() + 400 * H);
    assert.ok(!r.fellBack.includes(never.id) && !r.setAside.includes(never.id));
  });

  await check('a by-hand job waiting for another reason (a submit that may have gone out) is not the clock\'s to move', async () => {
    const q = await queued({ score: 85 }, { byHandFrom: 'A' }, 'hand');
    transition(q.id, 'writing');
    transition(q.id, 'written');
    transition(q.id, 'filling');
    transition(q.id, 'needs_you', { reason: 'Stopped by the kill switch during a live fill. Check the employer site before retrying.' });
    run("UPDATE campaigns SET status = 'paused' WHERE id = ?", q.c.id);
    const r = expireHandJobs(Date.now() + 49 * H);
    assert.ok(!r.fellBack.includes(q.id) && !r.setAside.includes(q.id));
  });

  section('B3 lanes: the "ready for you" message');

  await check('one message for the jobs ready, then nothing until new ones and the spacing allow', async () => {
    saveNotifySettings(DEFAULT_NOTIFY);
    // Earlier checks left by-hand jobs waiting: count them as already announced.
    setSetting('lanes.readyAlert', { at: null, jobs: readyJobs().map((r) => r.job_id) });
    const a = await readyHand({ score: 85, company: 'Wrenfield Maps' });
    const b = await readyHand({ score: 90, url: ROZEE('alert'), company: 'Tidewater Learning' });
    run("UPDATE jobs SET ai_grade = 'A' WHERE id = ?", a.id);
    run("UPDATE jobs SET ai_grade = 'S' WHERE id = ?", b.id);
    const sent: { kind: string; title: string; body: string }[] = [];
    const notify = async (kind: string, p: { title: string; body: string }) => void sent.push({ kind, ...p });
    const t = Date.now();
    assert.equal(await readyAlert(t, notify), 2);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].kind, 'ready');
    assert.equal(sent[0].title, '2 A and S-grade jobs are ready for you');
    assert.match(sent[0].body, /Wrenfield Maps, Full-Stack Developer \(form filled, press Submit\)/);
    assert.match(sent[0].body, /Tidewater Learning, Full-Stack Developer \(ready to paste\)/);
    assert.match(sent[0].body, /About 10 minutes in all/);
    assert.equal(await readyAlert(t + 60_000, notify), 0, 'nothing new');
    const c = await readyHand({ score: 85 });
    assert.equal(await readyAlert(t + 2 * H, notify), 0, 'at most one message every 3 hours');
    assert.equal(await readyAlert(t + 3 * H + 1, notify), 1, 'then only the new job');
    assert.match(sent[1].title, /^1 .*job is ready for you$/);
    void c;
  });

  await check('the message can be switched off', async () => {
    saveNotifySettings({ ...DEFAULT_NOTIFY, ready: { enabled: false, everyHours: 3 } });
    await readyHand({ score: 85 });
    let n = 0;
    assert.equal(await readyAlert(Date.now() + 100 * H, async () => void n++), 0);
    assert.equal(n, 0);
    saveNotifySettings(DEFAULT_NOTIFY);
  });

  await app.close();
}

import assert from 'node:assert/strict';
import type { Harness } from '../lib/harness.ts';

/**
 * Part B2: per-lane models (by-hand jobs write on Opus 5.5 whatever the owner set for the auto lane), spend tagged by
 * lane, the bot never sending a letter kept only for the owner, the ready-to-paste view, the Today "Ready for you"
 * item and the Applications lane filters. Made-up companies only.
 */
export default async function b2Hand({ check, section }: Harness) {
  const { run, get, now: dbNow, setSetting } = await import('../../server/db.ts');
  const { AppError } = await import('../../server/errors.ts');
  const AI = await import('../../server/ai/claude.ts');
  const C = await import('../../server/campaign/campaigns.ts');
  const { transition, pipelineState } = await import('../../server/campaign/pipeline.ts');
  const { setLane, READY_PREFIX } = await import('../../server/campaign/lanes.ts');
  const { recordStep } = await import('../../server/campaign/journal.ts');
  const { needsYouQueue } = await import('../../server/routes/today.ts');
  const { applicationsTable } = await import('../../server/routes/applist.ts');
  const { systemRoutes } = await import('../../server/routes/system.ts');
  const { default: Fastify } = await import('fastify');

  const before = AI.aiSettings();
  const T0 = Date.now();
  let seq = 0;
  const uid = (p: string) => `${p}-${++seq}-${Math.random().toString(36).slice(2, 7)}`;

  const app = Fastify();
  app.setErrorHandler((err: Error, _req, reply) => {
    if (err instanceof AppError) return reply.status(err.status).send({ error: err.code, message: err.message });
    return reply.status((err as { statusCode?: number }).statusCode ?? 500).send({ error: 'X', message: err.message });
  });
  await app.register(systemRoutes);
  await app.ready();

  section('B2 by hand: models per lane');

  await check('by-hand writing defaults to Opus 5.5 even when the auto lane is set to Sonnet', () => {
    setSetting('ai', { ...before, models: { ...before.models, write_letter: 'claude-sonnet-5-5', write_cv: 'claude-sonnet-5-5' }, handModels: {} });
    assert.equal(AI.modelFor('write_letter', 'auto'), 'claude-sonnet-5-5');
    assert.equal(AI.modelFor('write_letter', 'hand'), 'claude-opus-5-5');
    assert.equal(AI.modelFor('write_letter', null), 'claude-sonnet-5-5', 'no lane (old campaigns, manual drafts) is the auto choice');
    for (const t of AI.HAND_TASKS) assert.equal(AI.modelFor(t, 'hand'), 'claude-opus-5-5', t);
    // Tasks outside the writing set use one model in both lanes.
    assert.equal(AI.modelFor('match', 'hand'), AI.modelFor('match', 'auto'));
  });

  await check('the by-hand column is its own setting, and withLane picks it up inside the writer', async () => {
    setSetting('ai', { ...before, models: {}, handModels: { critic: 'claude-sonnet-5-5' } });
    assert.equal(AI.modelFor('critic', 'hand'), 'claude-sonnet-5-5');
    assert.equal(await AI.withLane('hand', async () => AI.modelFor('critic')), 'claude-sonnet-5-5');
    assert.equal(await AI.withLane('hand', async () => AI.modelFor('write_letter')), 'claude-opus-5-5');
    assert.equal(AI.modelFor('critic'), AI.DEFAULT_MODELS.critic, 'outside withLane nothing changes');
  });

  await check('spend is tagged with the lane, and Settings splits the month by lane', () => {
    const was = AI.monthSpendByLane();
    const usage = { input_tokens: 1_000_000, output_tokens: 0 } as Parameters<typeof AI.meterUsage>[2];
    AI.withLane('hand', () => AI.meterUsage('write_letter', 'claude-haiku-5-5', usage));
    AI.withCampaign('c-x', () => AI.withLane('auto', () => AI.meterUsage('write_letter', 'claude-haiku-5-5', usage)));
    const now = AI.monthSpendByLane();
    assert.ok(Math.abs(now.hand - was.hand - 0.1) < 1e-9, `hand +0.10 (${now.hand - was.hand})`);
    assert.ok(Math.abs(now.auto - was.auto - 0.1) < 1e-9);
    assert.equal(get<{ campaign_id: string }>("SELECT campaign_id FROM ai_usage WHERE lane = 'auto' ORDER BY id DESC LIMIT 1")?.campaign_id, 'c-x', 'the campaign tag survives');
  });

  await check('PUT /api/settings/ai saves the by-hand column, and a save without it keeps it', async () => {
    // The Settings screen sends a model for every task, and every by-hand task.
    const models = Object.fromEntries(AI.TASKS.map((t) => [t, AI.DEFAULT_MODELS[t]]));
    const handModels = { ...AI.DEFAULT_HAND_MODELS, write_letter: 'claude-sonnet-5-5' };
    let r = await app.inject({ method: 'PUT', url: '/api/settings/ai', payload: { models, handModels, monthlyBudgetUsd: 25 } });
    assert.equal(r.statusCode, 200, r.body);
    r = await app.inject({ method: 'PUT', url: '/api/settings/ai', payload: { models, monthlyBudgetUsd: 25 } });
    assert.equal(r.statusCode, 200);
    assert.equal(AI.modelFor('write_letter', 'hand'), 'claude-sonnet-5-5');
    const s = JSON.parse((await app.inject({ method: 'GET', url: '/api/settings' })).body) as { ai: { handModels: Record<string, string> }; handTasks: string[]; spendByLane: unknown };
    assert.equal(s.ai.handModels.write_letter, 'claude-sonnet-5-5');
    assert.deepEqual(s.handTasks, [...AI.HAND_TASKS]);
    assert.ok(s.spendByLane);
    setSetting('ai', before);
  });

  // ── A ready by-hand job ───────────────────────────────────────────────────
  function readyJob(how: 'form' | 'paste', over: { answers?: { label: string; value: string }[]; lint?: boolean } = {}) {
    const c = C.createCampaign({ name: uid('Hand'), config: {
      startsAt: new Date(T0 - 3_600_000).toISOString(),
      endsAt: new Date(T0 + 30 * 86_400_000).toISOString(),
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
      byHandFrom: 'A',
      byHandHours: 48,
    } });
    const id = uid('b2job');
    const ts = dbNow();
    run(
      `INSERT INTO jobs (id, fingerprint, source, url, title, company, location, category, found_at, updated_at, ai_score, ai_grade, apply_url_canonical)
       VALUES (?, ?, 'test', ?, 'Platform Engineer', 'Quillstone Analytics', 'Remote', 'web', ?, ?, 84, 'A', ?)`,
      id,
      id,
      `https://www.rozee.pk/job/${id}`,
      ts,
      ts,
      how === 'form' ? `https://boards.example.com/quillstone/${id}` : null,
    );
    transition(id, 'found', { campaignId: c.id });
    transition(id, 'filtered');
    transition(id, 'scored');
    transition(id, 'selected');
    setLane(id, 'hand', { by: 'pick', campaignId: c.id, at: new Date(T0 - 10 * 3_600_000).toISOString() });
    transition(id, 'writing');
    transition(id, 'written');
    transition(id, 'filling');
    const reason = `${READY_PREFIX} ${how === 'form' ? 'the form is filled and checked. Open the filled form, read it, and press Submit yourself.' : 'the CV, the letter and the answers are ready to paste.'}`;
    transition(id, 'needs_you', { reason });
    recordStep(T0, { campaignId: c.id, jobId: id, step: 'ready', status: how });
    const appId = uid('b2app');
    const notes = {
      writer: {
        status: 'written',
        shortAnswers: { why_company: 'Your analytics work for small clinics is the kind of product I want to build.' },
        quality: {
          critic: null,
          lint: { pass: over.lint ?? false, checks: over.lint ? [] : [{ id: 'sentence_spread', pass: false, value: '0.21', target: '0.35' }] },
          truth: { pass: true, issues: [] },
        },
      },
    };
    run(
      `INSERT INTO applications (id, job_id, status, subject, cover_letter, notes, answers, channel, reason, lane, created_at, updated_at)
       VALUES (?, ?, 'needs_you', 'Platform Engineer application', 'Dear Quillstone team, I build data tools.', ?, ?, ?, ?, 'hand', ?, ?)`,
      appId,
      id,
      JSON.stringify(notes),
      JSON.stringify(over.answers ?? []),
      how === 'form' ? 'ats' : 'email',
      reason,
      ts,
      ts,
    );
    return { c, id, appId };
  }

  section('B2 by hand: the ready-to-paste view');

  await check('the paste view has the link, CV, letter, answers, style notes and the clock', async () => {
    const { id, appId } = readyJob('paste', { answers: [{ label: 'Years of TypeScript', value: '4' }] });
    const r = await app.inject({ method: 'GET', url: `/api/applications/${appId}/paste` });
    assert.equal(r.statusCode, 200, r.body);
    const v = JSON.parse(r.body);
    assert.equal(v.jobId, id);
    assert.match(v.applyUrl, /rozee\.pk/);
    assert.equal(v.cvPdf, `/api/applications/${appId}/cv.pdf?download=1`);
    assert.equal(v.letter, 'Dear Quillstone team, I build data tools.');
    assert.deepEqual(v.answers.map((a: { label: string }) => a.label), ['Years of TypeScript', 'Why company'], 'what the form asked first, then the written answers');
    assert.deepEqual(v.styleNotes, [{ id: 'sentence_spread', value: '0.21', target: '0.35' }]);
    assert.equal(v.lane, 'hand');
    assert.equal(Date.parse(v.deadline), T0 - 10 * 3_600_000 + 48 * 3_600_000, '48 hours from the pick');
  });

  await check('a question about how the application was written is left for the owner, never answered', async () => {
    const { appId } = readyJob('paste', { answers: [{ label: 'I confirm no AI-generated content was used', value: 'Yes' }] });
    const v = JSON.parse((await app.inject({ method: 'GET', url: `/api/applications/${appId}/paste` })).body) as { answers: { label: string; answer: string; yours: boolean }[] };
    const q = v.answers.find((a) => /AI-generated/.test(a.label))!;
    assert.equal(q.yours, true);
    assert.equal(q.answer, '');
  });

  section('B2 by hand: Today and Applications');

  await check('Today lists a ready by-hand job as "ready", after interview replies and before questions', () => {
    const f = readyJob('form', { lint: true });
    const p = readyJob('paste');
    const q = needsYouQueue();
    const mine = q.filter((x): x is Extract<typeof x, { kind: 'ready' }> => x.kind === 'ready' && (x.jobId === f.id || x.jobId === p.id));
    assert.equal(mine.length, 2);
    const form = mine.find((x) => x.jobId === f.id)!;
    assert.equal(form.kind === 'ready' && form.how, 'form');
    assert.equal(form.kind === 'ready' && form.grade, 'A');
    assert.ok(form.kind === 'ready' && form.deadline);
    assert.ok(!q.some((x) => x.kind === 'finish' && x.jobId === f.id), 'not listed twice as "to finish"');
    const firstQuestion = q.findIndex((x) => x.kind === 'question');
    const lastReady = q.map((x) => x.kind).lastIndexOf('ready');
    if (firstQuestion >= 0) assert.ok(lastReady < firstQuestion);
    const firstInterview = q.findIndex((x) => x.kind === 'reply' && x.interview);
    if (firstInterview >= 0) assert.ok(firstInterview < q.findIndex((x) => x.kind === 'ready'));
  });

  await check('Applications: the By hand and Applies itself filters, with the lane and the clock on each row', () => {
    const { c, id } = readyJob('paste');
    const t = applicationsTable({ view: 'hand', campaignId: c.id, limit: 50, offset: 0 });
    assert.equal(t.counts.hand, 1);
    assert.equal(t.counts.auto, 0);
    const row = t.rows.find((r) => r.jobId === id)!;
    assert.equal(row.lane, 'hand');
    assert.equal(row.grade, 'A');
    assert.ok(row.deadline);
    assert.equal(applicationsTable({ view: 'auto', campaignId: c.id, limit: 50, offset: 0 }).rows.length, 0);
    void pipelineState;
  });

  await app.close();
}

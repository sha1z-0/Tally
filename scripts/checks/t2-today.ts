import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Harness } from '../lib/harness.ts';

/**
 * Tally Phase 2: GET /api/today, the Today screen's read model. It must be
 * read-only, order the needs-you queue the way the plan says, keep campaign
 * drafts that are waiting their turn out of the queue, and draw one strip line
 * per job found since local midnight.
 */
export default async function tallyToday({ check, section }: Harness) {
  const { all, get, run } = await import('../../server/db.ts');
  const { AppError } = await import('../../server/errors.ts');
  const { systemRoutes } = await import('../../server/routes/system.ts');
  const { transition } = await import('../../server/campaign/pipeline.ts');
  const { furthest, isCaptcha, needsYouQueue } = await import('../../server/routes/today.ts');
  const { default: Fastify } = await import('fastify');

  section('Tally: the Today read model');

  await check('how far a job got maps onto the six strip heights', () => {
    assert.equal(furthest(null, false, null), 'found');
    assert.equal(furthest('filtered', false, null), 'found');
    assert.equal(furthest('skipped', true, null), 'scored', 'a scored job set aside still shows it was scored');
    assert.equal(furthest('selected', true, null), 'picked');
    assert.equal(furthest('writing', true, null), 'picked');
    assert.equal(furthest('written', true, 'draft'), 'written');
    assert.equal(furthest('filling', true, null), 'written');
    assert.equal(furthest('needs_you', true, 'needs_you'), 'held');
    assert.equal(furthest('submitted', true, 'sent'), 'sent');
    assert.equal(furthest(null, true, 'sent'), 'sent', 'a hand-sent application counts as sent');
    assert.ok(isCaptcha('Stopped at a reCAPTCHA on the last page'));
    assert.ok(isCaptcha('hCaptcha challenge'));
    assert.ok(!isCaptcha('The form wants a cover letter upload we do not have'));
    assert.ok(!isCaptcha(null));
  });

  const app = Fastify();
  app.setErrorHandler((err: Error, _req, reply) => {
    if (err instanceof AppError) return reply.status(err.status).send({ error: err.code, message: err.message });
    return reply.status((err as { statusCode?: number }).statusCode ?? 500).send({ error: 'X', message: err.message });
  });
  await app.register(systemRoutes);
  await app.ready();
  const getJson = async (url: string) => {
    const r = await app.inject({ method: 'GET', url });
    return { status: r.statusCode, json: JSON.parse(r.body) as Record<string, unknown> };
  };

  // Made-up jobs, all found a minute ago unless said otherwise.
  const tag = crypto.randomUUID().slice(0, 8);
  const nowIso = new Date().toISOString();
  const yesterday = new Date(Date.now() - 36 * 3600_000).toISOString();
  const ids: string[] = [];
  const job = (name: string, foundAt = nowIso, score: number | null = 70) => {
    const id = `t2-${name}-${tag}`;
    ids.push(id);
    run(
      `INSERT INTO jobs (id, fingerprint, source, url, title, company, location, remote, category, tags, found_at, updated_at, ai_score, ai_grade, sources)
       VALUES (?, ?, 'fixture', ?, ?, ?, 'Remote', 1, 'software', '[]', ?, ?, ?, ?, '[]')`,
      id,
      `fp-${id}`,
      `https://jobs.today-check.example.net/${id}`,
      `${name} Engineer`,
      `Today Check ${name}`,
      foundAt,
      nowIso,
      score,
      score === null ? null : 'B',
    );
    return id;
  };
  const walk = (id: string, to: string) => {
    const path = ['found', 'filtered', 'scored', 'selected', 'writing', 'written', 'filling', 'needs_you'];
    for (const s of path.slice(0, path.indexOf(to) + 1)) transition(id, s as never, { campaignId: null, reason: s === 'needs_you' ? 'Stopped at a reCAPTCHA on the last page' : undefined });
  };
  const application = (jobId: string, status: string, extra: { reason?: string; sentAt?: string } = {}) => {
    const id = crypto.randomUUID();
    run(
      'INSERT INTO applications (id, job_id, status, channel, reason, sent_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      jobId,
      status,
      'ats',
      extra.reason ?? null,
      extra.sentAt ?? null,
      nowIso,
      nowIso,
    );
    return id;
  };

  const plain = job('Plain', nowIso, null);
  const old = job('Old', yesterday);
  const captcha = job('Captcha');
  walk(captcha, 'needs_you');
  const captchaApp = application(captcha, 'needs_you', { reason: 'Stopped at a reCAPTCHA on the last page' });
  const asked = job('Asked');
  walk(asked, 'needs_you');
  const queued = job('Queued');
  walk(queued, 'written');
  const queuedDraft = application(queued, 'draft');
  const manual = job('Manual');
  const manualDraft = application(manual, 'draft');
  const sent = job('Sent');
  application(sent, 'sent', { sentAt: nowIso });

  const qIds = [crypto.randomUUID(), crypto.randomUUID()];
  const norm = `do you hold a pilot licence ${tag}`;
  run("INSERT INTO unknown_questions (id, question_raw, question_norm, job_id, field_kind, options, status, created_at) VALUES (?, 'Do you hold a pilot licence?', ?, ?, 'radio', '[\"Yes\",\"No\"]', 'open', ?)", qIds[0], norm, asked, nowIso);
  run("INSERT INTO unknown_questions (id, question_raw, question_norm, job_id, field_kind, options, status, created_at) VALUES (?, 'Do you hold a pilot licence?', ?, ?, 'radio', '[\"Yes\",\"No\"]', 'open', ?)", qIds[1], norm, plain, nowIso);

  const replyId = crypto.randomUUID();
  run(
    'INSERT INTO inbox_messages (id, message_id, from_addr, subject, received_at, class, application_id, data, handled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)',
    replyId,
    `<${replyId}@today-check.example.net>`,
    'Talent <talent@today-check.example.net>',
    'A short call this week?',
    nowIso,
    'interview_invite',
    null,
    JSON.stringify({ summary: 'A 30-minute call this week.', company: 'Today Check Replies' }),
  );

  const tables = ['jobs', 'pipeline', 'pipeline_log', 'applications', 'unknown_questions', 'inbox_messages', 'events', 'ai_usage'];
  const counts = () => Object.fromEntries(tables.map((t) => [t, get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`)?.n ?? 0]));

  try {
    const before = counts();
    const r = await getJson('/api/today');

    await check('GET /api/today answers with every part of the screen and writes nothing', () => {
      assert.equal(r.status, 200);
      for (const k of ['totals', 'strip', 'queue', 'inProgress', 'spend', 'recent', 'next', 'setup']) assert.ok(k in r.json, k);
      assert.deepEqual(counts(), before, 'no table changed');
    });

    const queue = r.json.queue as { kind: string; id: string; jobId?: string; unblocks?: number; applicationId?: string; href?: string }[];
    const mine = queue.filter((q) => (q.kind === 'reply' ? q.id === replyId : q.jobId ? ids.includes(q.jobId) : false));

    await check('the queue puts an interview first, then the question, then the CAPTCHA, then the draft', () => {
      assert.deepEqual(
        mine.map((q) => q.kind),
        ['reply', 'question', 'captcha', 'draft'],
      );
      assert.equal(mine[0].href, `#/inbox?message=${replyId}`);
    });

    await check('a question asked by two forms is one item that says it unblocks the other', () => {
      const qs = mine.filter((q) => q.kind === 'question');
      assert.equal(qs.length, 1);
      assert.equal(qs[0].unblocks, 1);
    });

    await check('a job held for a question is not listed twice as a form to finish', () => {
      assert.ok(!mine.some((q) => q.kind !== 'question' && q.jobId === asked));
      assert.equal(mine.find((q) => q.kind === 'captcha')?.applicationId, captchaApp);
    });

    await check('a campaign draft waiting its turn stays out of the queue; a hand-made draft is in it', () => {
      assert.ok(!queue.some((q) => q.kind === 'draft' && q.id === queuedDraft));
      assert.ok(queue.some((q) => q.kind === 'draft' && q.id === manualDraft));
    });

    await check('the strip has one line per job found today, and none for yesterday', () => {
      const strip = r.json.strip as { jobId: string; furthest: string }[];
      const by = Object.fromEntries(strip.filter((s) => ids.includes(s.jobId)).map((s) => [s.jobId, s.furthest]));
      assert.equal(by[old], undefined);
      assert.equal(by[plain], 'found');
      assert.equal(by[captcha], 'held');
      assert.equal(by[queued], 'written');
      assert.equal(by[manual], 'scored');
      assert.equal(by[sent], 'sent');
      const totals = r.json.totals as Record<string, number>;
      assert.equal(totals.found, (r.json.strip as unknown[]).length, 'the found total matches the lines drawn');
      assert.equal(totals.needYou, queue.length);
      assert.ok(totals.scored >= totals.picked && totals.picked >= totals.sent);
    });

    await check('in progress lists the jobs a campaign is working, with the one waiting on you', () => {
      const rows = r.json.inProgress as { jobId: string; state: string }[];
      assert.equal(rows.find((x) => x.jobId === queued)?.state, 'written');
      assert.equal(rows.find((x) => x.jobId === captcha)?.state, 'needs_you');
      assert.ok(!rows.some((x) => x.jobId === plain));
    });

    await check('a re-queued job leaves the queue even though its old application still says needs you', () => {
      application(asked, 'needs_you', { reason: 'Waiting for your answer to a form question.' });
      run("UPDATE unknown_questions SET status = 'answered' WHERE question_norm = ?", norm);
      run("UPDATE pipeline SET state = 'selected' WHERE job_id = ?", asked);
      try {
        assert.ok(!needsYouQueue().some((q) => q.kind !== 'reply' && 'jobId' in q && q.jobId === asked));
      } finally {
        run("UPDATE pipeline SET state = 'needs_you' WHERE job_id = ?", asked);
        run("UPDATE unknown_questions SET status = 'open' WHERE question_norm = ?", norm);
        run("DELETE FROM applications WHERE job_id = ? AND status = 'needs_you'", asked);
      }
    });

    await check('the Today badge in the shell is the length of the queue', async () => {
      const shell = await getJson('/api/shell');
      assert.equal((shell.json.counts as { today: number }).today, needsYouQueue().length);
    });

    await check('spend figures are numbers, with cost per application only once something was sent', () => {
      const s = r.json.spend as { today: number; month: number; budget: number; sentThisMonth: number; perSent: number | null };
      for (const k of ['today', 'month', 'budget', 'sentThisMonth'] as const) assert.equal(typeof s[k], 'number', k);
      assert.ok(s.sentThisMonth >= 1);
      assert.equal(typeof s.perSent, 'number');
    });
  } finally {
    await app.close();
    run('DELETE FROM inbox_messages WHERE id = ?', replyId);
    for (const q of qIds) run('DELETE FROM unknown_questions WHERE id = ?', q);
    for (const id of ids) {
      run('DELETE FROM applications WHERE job_id = ?', id);
      run('DELETE FROM pipeline_log WHERE job_id = ?', id);
      run('DELETE FROM pipeline WHERE job_id = ?', id);
      run('DELETE FROM jobs WHERE id = ?', id);
    }
    assert.equal(all('SELECT id FROM jobs WHERE id LIKE ?', `t2-%-${tag}`).length, 0);
  }
}

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Harness } from '../lib/harness.ts';

/**
 * Tally Phase 3: GET /api/applications/table, the Applications screen's read model.
 * Read-only; views hold the right jobs; skipped jobs carry their reason; search,
 * campaign filter and paging work alongside the routes the old pages use.
 */
export default async function tallyApplications({ check, section }: Harness) {
  const { get, run } = await import('../../server/db.ts');
  const { AppError } = await import('../../server/errors.ts');
  const { systemRoutes } = await import('../../server/routes/system.ts');
  const { applicationRoutes } = await import('../../server/routes/applications.ts');
  const { transition } = await import('../../server/campaign/pipeline.ts');
  const { default: Fastify } = await import('fastify');

  section('Tally: the Applications table');
  const app = Fastify();
  app.setErrorHandler((err: Error, _req, reply) => {
    if (err instanceof AppError) return reply.status(err.status).send({ error: err.code, message: err.message });
    return reply.status((err as { statusCode?: number }).statusCode ?? 500).send({ error: 'X', message: err.message });
  });
  await app.register(systemRoutes);
  await app.register(applicationRoutes);
  await app.ready();
  const getJson = async (url: string) => {
    const r = await app.inject({ method: 'GET', url });
    return { status: r.statusCode, json: JSON.parse(r.body) as Record<string, unknown> };
  };

  const tag = crypto.randomUUID().slice(0, 8);
  const ts = new Date().toISOString();
  const ids: string[] = [];
  const job = (name: string) => {
    const id = `t3-${name}-${tag}`;
    ids.push(id);
    run(
      `INSERT INTO jobs (id, fingerprint, source, url, title, company, location, remote, category, tags, found_at, updated_at, ai_score, ai_grade, sources)
       VALUES (?, ?, 'fixture', ?, ?, ?, 'Remote', 1, 'software', '[]', ?, ?, 72, 'B', '[]')`,
      id,
      `fp-${id}`,
      `https://jobs.table-check.example.net/${id}`,
      `${name} Engineer`,
      `Tablecheck ${tag} ${name}`,
      ts,
      ts,
    );
    return id;
  };
  const walk = (id: string, path: string[]) => {
    for (const s of path) transition(id, s as never, { campaignId: null, reason: s === 'skipped' ? 'Not remote, or locked to another country' : undefined });
  };
  const application = (jobId: string, status: string, sentAt: string | null = null) =>
    run('INSERT INTO applications (id, job_id, status, channel, sent_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', crypto.randomUUID(), jobId, status, 'ats', sentAt, ts, ts);

  const writing = job('Writing');
  walk(writing, ['found', 'filtered', 'scored', 'selected', 'writing']);
  const held = job('Held');
  walk(held, ['found', 'filtered', 'scored', 'selected', 'writing', 'written', 'filling', 'needs_you']);
  const sent = job('Sent');
  walk(sent, ['found', 'filtered', 'scored', 'selected', 'writing', 'written', 'filling', 'verified', 'submitted']);
  application(sent, 'sent', ts);
  const queued = job('Queued');
  walk(queued, ['found', 'filtered', 'scored', 'selected', 'writing', 'written']);
  application(queued, 'draft');
  const manual = job('Manual');
  application(manual, 'draft');
  const setAside = job('Aside');
  walk(setAside, ['found', 'filtered', 'skipped']);
  const onlyFound = job('Found');
  walk(onlyFound, ['found']);

  const q = `q=${encodeURIComponent(`Tablecheck ${tag}`)}`;
  const mine = (rows: { jobId: string }[]) => rows.map((r) => r.jobId).filter((id) => ids.includes(id)).sort();

  try {
    const before = get<{ n: number }>('SELECT (SELECT COUNT(*) FROM pipeline) + (SELECT COUNT(*) FROM applications) + (SELECT COUNT(*) FROM pipeline_log) AS n')?.n;
    const all = await getJson(`/api/applications/table?${q}`);

    await check('the table lists every job that was picked or written, and nothing only found or set aside', () => {
      assert.equal(all.status, 200);
      assert.deepEqual(mine(all.json.rows as { jobId: string }[]), [writing, held, sent, queued, manual].sort());
      const counts = all.json.counts as Record<string, number>;
      assert.equal(counts.all, 5);
      assert.equal(counts.skipped, 1);
    });

    await check('Needs you holds the held job and the hand-made draft, not the campaign draft waiting its turn', async () => {
      const r = await getJson(`/api/applications/table?view=needs&${q}`);
      assert.deepEqual(mine(r.json.rows as { jobId: string }[]), [held, manual].sort());
    });

    await check('Sent holds what went out', async () => {
      const r = await getJson(`/api/applications/table?view=sent&${q}`);
      const rows = r.json.rows as { jobId: string; application: { sentAt: string } }[];
      assert.deepEqual(mine(rows), [sent]);
      assert.equal(rows[0].application.sentAt, ts);
    });

    await check('a set-aside job shows the reason it was set aside', async () => {
      const r = await getJson(`/api/applications/table?view=skipped&${q}`);
      const rows = r.json.rows as { jobId: string; skipReason: string | null }[];
      assert.deepEqual(mine(rows), [setAside]);
      assert.equal(rows[0].skipReason, 'Not remote, or locked to another country');
    });

    await check('search, the campaign filter, paging and bad input', async () => {
      assert.equal(((await getJson('/api/applications/table?q=no-such-company-anywhere')).json.rows as unknown[]).length, 0);
      const none = await getJson(`/api/applications/table?campaignId=none&${q}`);
      assert.equal(mine(none.json.rows as { jobId: string }[]).length, 5, 'jobs outside campaigns');
      const other = await getJson(`/api/applications/table?campaignId=${crypto.randomUUID()}&${q}`);
      assert.equal((other.json.rows as unknown[]).length, 0);
      const page = await getJson(`/api/applications/table?limit=2&offset=2&${q}`);
      assert.equal((page.json.rows as unknown[]).length, 2);
      assert.equal((await getJson('/api/applications/table?view=bogus')).status, 400);
      assert.equal((await getJson('/api/applications/table?limit=0')).status, 400);
    });

    await check('the route does not shadow a real application id, and writes nothing', async () => {
      assert.equal((await getJson(`/api/applications/${crypto.randomUUID()}`)).status, 404);
      const after = get<{ n: number }>('SELECT (SELECT COUNT(*) FROM pipeline) + (SELECT COUNT(*) FROM applications) + (SELECT COUNT(*) FROM pipeline_log) AS n')?.n;
      assert.equal(after, before);
    });
  } finally {
    await app.close();
    for (const id of ids) {
      run('DELETE FROM applications WHERE job_id = ?', id);
      run('DELETE FROM pipeline_log WHERE job_id = ?', id);
      run('DELETE FROM pipeline WHERE job_id = ?', id);
      run('DELETE FROM jobs WHERE id = ?', id);
    }
  }
}

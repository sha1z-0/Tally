import assert from 'node:assert/strict';
import type { Harness } from '../lib/harness.ts';

/**
 * Part B5: the Results view. Sent, replies and interviews split by lane, grade and source; rates only from enough sent;
 * honest about a mailbox that is not connected. Made-up companies only.
 */
export default async function b5Results({ check, section }: Harness) {
  const { run, now } = await import('../../server/db.ts');
  const { resultsView, MIN_FOR_RATE } = await import('../../server/routes/results.ts');
  const { systemRoutes } = await import('../../server/routes/system.ts');
  const { default: Fastify } = await import('fastify');

  const campaignId = `b5-camp-${Math.random().toString(36).slice(2, 7)}`;
  let seq = 0;
  /** A sent application, with its reply when there was one. */
  const sent = (o: { lane: 'hand' | 'auto' | null; source: string; grade: string; reply?: string | null; daysAgo?: number }) => {
    const id = `b5-${++seq}-${Math.random().toString(36).slice(2, 6)}`;
    const at = new Date(Date.now() - (o.daysAgo ?? 2) * 86_400_000).toISOString();
    run(
      `INSERT INTO jobs (id, fingerprint, source, url, title, company, location, category, found_at, updated_at, ai_grade) VALUES (?, ?, ?, ?, 'Analyst', 'Brightfern Data', 'Remote', 'data_ai', ?, ?, ?)`,
      id,
      id,
      o.source,
      `https://jobs.example.com/${id}`,
      at,
      at,
      o.grade,
    );
    run("INSERT INTO applications (id, job_id, status, sent_at, lane, campaign_id, created_at, updated_at) VALUES (?, ?, 'sent', ?, ?, ?, ?, ?)", `a-${id}`, id, at, o.lane, campaignId, at, at);
    if (o.reply !== undefined) run('INSERT INTO outcomes (application_id, replied, reply_class, days_to_reply, updated_at) VALUES (?, ?, ?, 3, ?)', `a-${id}`, o.reply ? 1 : 0, o.reply, now());
  };

  for (let i = 0; i < 6; i++) sent({ lane: 'hand', source: 'rozee', grade: 'A', reply: i < 3 ? (i === 0 ? 'interview_invite' : 'rejection') : null });
  for (let i = 0; i < 6; i++) sent({ lane: 'auto', source: 'greenhouse', grade: 'B', reply: i === 0 ? 'recruiter_question' : null });
  sent({ lane: null, source: 'greenhouse', grade: 'B' });
  sent({ lane: 'hand', source: 'lever', grade: 'S', daysAgo: 200 });
  // Not sent: never counted.
  run(
    "INSERT INTO applications (id, job_id, status, lane, campaign_id, created_at, updated_at) SELECT ?, job_id, 'draft', 'hand', ?, ?, ? FROM applications WHERE campaign_id = ? LIMIT 1",
    `b5-draft-${campaignId}`,
    campaignId,
    now(),
    now(),
    campaignId,
  );

  section('B5 results: by lane, grade and source');

  await check('sent, replies and interviews split by lane, with jobs from before lanes on their own line', () => {
    const v = resultsView({ campaignId });
    assert.equal(v.totals.sent, 14);
    assert.deepEqual(v.byLane.map((r) => r.key), ['hand', 'auto', 'before']);
    const hand = v.byLane[0];
    assert.deepEqual([hand.sent, hand.replied, hand.interviews, hand.rejections], [7, 3, 1, 2]);
    assert.equal(hand.replyRate, Math.round((3 / 7) * 1000) / 1000);
    const auto = v.byLane[1];
    assert.deepEqual([auto.sent, auto.replied, auto.interviews], [6, 1, 0]);
    assert.equal(v.byLane[2].label, 'Before lanes');
    assert.equal(v.byLane[2].replyRate, null, `no rate below ${MIN_FOR_RATE} sent`);
  });

  await check('by grade in grade order, and by source most-sent first', () => {
    const v = resultsView({ campaignId });
    assert.deepEqual(v.byGrade.map((r) => r.key), ['S', 'A', 'B']);
    assert.deepEqual(v.bySource.map((r) => [r.label, r.sent]), [['Greenhouse', 7], ['Rozee', 6], ['Lever', 1]]);
  });

  await check('the period narrows it, and the API answers the same', async () => {
    assert.equal(resultsView({ campaignId, days: 90 }).totals.sent, 13);
    const app = Fastify();
    await app.register(systemRoutes);
    const r = await app.inject({ method: 'GET', url: `/api/results?campaignId=${campaignId}&days=90` });
    assert.equal(r.statusCode, 200);
    assert.equal(JSON.parse(r.body).totals.sent, 13);
    await app.close();
  });

  await check('with no mailbox connected the view says the reply counts are not known', () => {
    const v = resultsView({ campaignId });
    assert.equal(v.mailbox.connected, false);
  });
}

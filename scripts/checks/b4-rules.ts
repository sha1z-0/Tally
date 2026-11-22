import assert from 'node:assert/strict';
import type { Harness } from '../lib/harness.ts';

/**
 * Part B4: the writing rulebook. With nothing changed every check and prompt is as before; the owner's banned phrases
 * are found and named in the prompts; switched-off rules stop failing letters; locked rules stay on; measures loosen;
 * an edited letter that goes out joins the voice bank and phrases removed twice are suggested. Made-up text only.
 */
export default async function b4Rules({ check, section }: Harness) {
  const { run, now, setSetting, all } = await import('../../server/db.ts');
  const { AppError } = await import('../../server/errors.ts');
  const RB = await import('../../server/writer/rulebook.ts');
  const { findTells } = await import('../../server/writer/humanizer.ts');
  const { lintShort } = await import('../../server/writer/lint.ts');
  const { learnFromEdit, removedPhrases, suggestedBans, MAX_EDIT_PASSAGES } = await import('../../server/writer/learnEdits.ts');
  const { listVoice, deleteVoice } = await import('../../server/profile/voice.ts');
  const { rulebookRoutes } = await import('../../server/writer/rulesView.ts');
  const { default: Fastify } = await import('fastify');

  const reset = () => setSetting('writing.rules', {});
  reset();
  const app = Fastify();
  app.setErrorHandler((err: Error, _req, reply) => {
    if (err instanceof AppError) return reply.status(err.status).send({ error: err.code, message: err.message });
    return reply.status((err as { statusCode?: number }).statusCode ?? 500).send({ error: 'X', message: err.message });
  });
  await app.register(rulebookRoutes);
  await app.ready();

  section('B4 rulebook: rules the owner can change');

  await check('with nothing changed, no prompt gains a line and no owner rule is found', () => {
    assert.equal(RB.ownerRulesBlock(), '');
    assert.ok(!findTells('A short note about sincerely delightful widgets.').some((t) => t.rule === 'banned-by-you'));
  });

  await check('a banned phrase is found in any letter, fails the check, and is named in the letter prompt', () => {
    RB.saveRulebook({ banned: ['Hit The Ground Running'] });
    const tells = findTells('I can hit the  ground running on your data team.');
    assert.ok(tells.some((t) => t.rule === 'banned-by-you' && /hit the\s+ground running/i.test(t.match)));
    assert.equal(lintShort('I can hit the ground running on your data team.').checks.find((c) => c.id === 'banned_phrases')?.pass, false);
    assert.match(RB.ownerRulesBlock(), /Never use these phrases.*"hit the ground running"/);
    reset();
  });

  await check('a rule switched off stops failing letters but still reports what it found', () => {
    const triad = 'I write clean, tested and documented code for small teams.';
    assert.equal(lintShort(triad).checks.find((c) => c.id === 'rule_of_three')?.pass, false);
    RB.saveRulebook({ off: ['rule_of_three', 'passionate'] });
    const c = lintShort(triad).checks.find((x) => x.id === 'rule_of_three')!;
    assert.equal(c.pass, true);
    assert.match(c.target, /switched off by you/);
    assert.ok(!findTells('I am passionate about maps.').some((t) => t.rule === 'passionate'));
    assert.match(RB.ownerRulesBlock(), /switched these style rules off.*rule_of_three/);
    reset();
    assert.ok(findTells('I am passionate about maps.').some((t) => t.rule === 'passionate'), 'back on after a reset');
  });

  await check('rules that keep a letter from going out broken cannot be switched off', () => {
    assert.throws(() => RB.saveRulebook({ off: ['placeholder'] }), /stay on/);
    assert.ok(findTells('Dear [Company Name] team').some((t) => t.rule === 'placeholder'));
  });

  await check('a loosened measure changes the target', () => {
    const two = 'Small team, real users — and a deadline — so I shipped it.';
    assert.equal(lintShort(two).checks.find((c) => c.id === 'em_dashes')?.pass, false);
    RB.saveRulebook({ loosen: { emDashesMax: 2 } });
    const c = lintShort(two).checks.find((x) => x.id === 'em_dashes')!;
    assert.equal(c.pass, true);
    assert.equal(c.target, '≤ 2');
    reset();
  });

  await check('the API shows every rule in four groups, saves changes and refuses a locked one', async () => {
    const v = JSON.parse((await app.inject({ method: 'GET', url: '/api/writing/rules' })).body) as { groups: { id: string; rules: { id: string; on: boolean; locked: boolean }[] }[]; limits: string[] };
    assert.deepEqual(v.groups.map((g) => g.id), ['words', 'structures', 'sentences', 'edges']);
    const ids = v.groups.flatMap((g) => g.rules.map((r) => r.id));
    for (const id of ['passionate', 'rule_of_three', 'burstiness', 'specific_opening', 'placeholder']) assert.ok(ids.includes(id), id);
    assert.ok(v.limits.some((l) => /detector/.test(l)));
    const r = await app.inject({ method: 'PUT', url: '/api/writing/rules', payload: { off: ['ai-transitions'], banned: ['synergy'] } });
    assert.equal(r.statusCode, 200);
    const after = JSON.parse(r.body) as { groups: { rules: { id: string; on: boolean }[] }[]; banned: { phrase: string }[] };
    assert.equal(after.groups.flatMap((g) => g.rules).find((x) => x.id === 'ai-transitions')?.on, false);
    assert.deepEqual(after.banned.map((b) => b.phrase), ['synergy']);
    assert.equal((await app.inject({ method: 'PUT', url: '/api/writing/rules', payload: { off: ['length'] } })).statusCode, 400);
    reset();
  });

  section('B4 rulebook: learning from the owner\'s edits');

  await check('removed phrases: the longest new phrase, never plain stopwords or names', () => {
    const got = removedPhrases('I would love to bring my deep expertise to Quillmark Labs and its team.', 'I would like to bring my experience to Quillmark Labs and its team.', ['Quillmark Labs']);
    assert.ok(got.includes('love to bring my') || got.some((p) => p.includes('deep expertise')), got.join(' | '));
    assert.ok(got.some((p) => p.includes('deep expertise')));
    assert.ok(!got.some((p) => p.includes('quillmark')));
    assert.ok(!got.includes('to the'));
  });

  let seq = 0;
  /** A written application whose letter the owner then edited. */
  const edited = (original: string, final: string) => {
    const id = `b4-${++seq}-${Math.random().toString(36).slice(2, 6)}`;
    run(
      `INSERT INTO jobs (id, fingerprint, source, url, title, company, location, category, found_at, updated_at) VALUES (?, ?, 'test', ?, 'Data Engineer', 'Fernmoor Analytics', 'Remote', 'data_ai', ?, ?)`,
      id,
      id,
      `https://jobs.example.com/${id}`,
      now(),
      now(),
    );
    run("INSERT INTO letter_variants (id, application_id, variant, text) VALUES (?, ?, 'story', ?)", `v-${id}`, `a-${id}`, original);
    run("INSERT INTO applications (id, job_id, status, cover_letter, variant_id, created_at, updated_at) VALUES (?, ?, 'needs_you', ?, ?, ?, ?)", `a-${id}`, id, final, `v-${id}`, now(), now());
    return `a-${id}`;
  };
  const LONG = 'At the clinic we moved every nightly report into one small pipeline, and the morning checks went from an hour to ten minutes. I wrote the loader, the tests and the alerting, and I kept the old reports running until the new ones matched them line for line. ';
  const letter = (extra: string) => `Dear Fernmoor team,\n\n${extra} ${LONG.repeat(2)}\n\nBest regards`;

  await check('an edited letter that goes out joins the voice bank as "from an edit", once', () => {
    const before = listVoice().length;
    const appId = edited(letter('I bring a proven track record in data pipelines.'), letter('I build data pipelines that people rely on.'));
    const l = learnFromEdit(appId);
    assert.ok(l.passageId);
    const p = listVoice().find((v) => v.id === l.passageId)!;
    assert.ok(p.tags.includes('from-edit') && p.tags.includes(`application:${appId}`));
    assert.match(p.prompt, /From your edit of the letter to Fernmoor Analytics \(Data Engineer\)/);
    assert.ok(!/Dear Fernmoor team/.test(p.text), 'the greeting and sign-off are left out');
    assert.ok(l.phrases.some((x) => x.includes('proven track record')));
    assert.equal(learnFromEdit(appId).passageId, null, 'a second call adds nothing');
    assert.equal(listVoice().length, before + 1);
  });

  await check('an unedited letter teaches nothing', () => {
    const t = letter('I build data pipelines that people rely on.');
    const l = learnFromEdit(edited(t, t));
    assert.equal(l.passageId, null);
    assert.deepEqual(l.phrases, []);
  });

  await check('a phrase removed from two letters is suggested; accepting bans it, dismissing silences it', () => {
    assert.ok(!suggestedBans().some((s) => s.phrase.includes('proven track record')), 'once is not enough');
    learnFromEdit(edited(letter('My proven track record speaks for itself here.'), letter('My work speaks for itself here.')));
    const s = suggestedBans().find((x) => x.phrase.includes('proven track record'));
    assert.ok(s, JSON.stringify(suggestedBans()));
    assert.equal(s!.letters, 2);
    RB.decideSuggestion(s!.phrase, true);
    assert.ok(RB.rulebook().banned.some((b) => b.phrase === s!.phrase && b.from === 'your_edits'));
    assert.ok(!suggestedBans().some((x) => x.phrase === s!.phrase), 'no longer suggested once banned');
    reset();
    RB.decideSuggestion(s!.phrase, false);
    assert.ok(!suggestedBans().some((x) => x.phrase === s!.phrase), 'dismissed for good');
    reset();
  });

  await check(`at most ${MAX_EDIT_PASSAGES} passages from edits are kept, oldest dropped`, () => {
    for (let i = 0; i < MAX_EDIT_PASSAGES + 2; i++) learnFromEdit(edited(letter(`Version ${i} of a line I later cut.`), letter(`Version ${i} of a line I kept instead.`)));
    assert.equal(listVoice().filter((v) => v.tags.includes('from-edit')).length, MAX_EDIT_PASSAGES);
  });

  // Leave the voice bank and the rulebook as they were for the modules after this one.
  for (const v of listVoice().filter((x) => x.tags.includes('from-edit'))) deleteVoice(v.id);
  run("DELETE FROM edit_phrases WHERE application_id LIKE 'a-b4-%'");
  reset();
  void all;
  await app.close();
}

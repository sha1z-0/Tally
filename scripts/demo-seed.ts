/**
 * Fills a scratch install with a made-up day, so the Tally screens can be checked by eye:
 * jobs found today at every stage, a form question shared by three jobs, a CAPTCHA,
 * a draft to approve, an interview reply, spend and recent events. Every company and
 * person here is invented.
 *
 *   BUREAU_DATA_DIR=<scratch folder> npx tsx scripts/demo-seed.ts
 *
 * It refuses to run without BUREAU_DATA_DIR, or against a real install's data folder.
 * Running it again replaces the previous demo rows (ids start with "demo-"), with times moved to today.
 * The demo campaign is left paused so the engine does no work on it.
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = process.env.BUREAU_DATA_DIR ? path.resolve(process.env.BUREAU_DATA_DIR) : null;
const forbidden = [path.join(root, 'data'), path.resolve(root, '..', 'JobHunt', 'data')].map((p) => p.toLowerCase());
if (!target || forbidden.includes(target.toLowerCase())) {
  console.error('demo-seed: set BUREAU_DATA_DIR to a scratch folder (never a real install). Nothing was written.');
  process.exit(1);
}

const { all, get, run, getSetting, setSetting } = await import('../server/db.ts');
const { createCampaign } = await import('../server/campaign/campaigns.ts');
const { defaultMatchConfig } = await import('../server/match/settings.ts');

// Deterministic, so the picture is the same every run.
let seed = 20261119;
const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];

// ── Clear the previous demo ──────────────────────────────────────────
const demoJobs = all<{ id: string }>("SELECT id FROM jobs WHERE id LIKE 'demo-%'").map((r) => r.id);
for (const id of demoJobs) {
  run('DELETE FROM applications WHERE job_id = ?', id);
  run('DELETE FROM pipeline_log WHERE job_id = ?', id);
  run('DELETE FROM pipeline WHERE job_id = ?', id);
  run('DELETE FROM unknown_questions WHERE job_id = ?', id);
  run('DELETE FROM campaign_steps WHERE job_id = ?', id);
}
run("DELETE FROM jobs WHERE id LIKE 'demo-%'");
run("DELETE FROM inbox_messages WHERE id LIKE 'demo-%'");
const prior = getSetting<{ events: number[]; usage: number[]; campaign: string | null }>('demo.rows', { events: [], usage: [], campaign: null });
for (const id of prior.events) run('DELETE FROM events WHERE id = ?', id);
for (const id of prior.usage) run('DELETE FROM ai_usage WHERE id = ?', id);
if (prior.campaign) run('DELETE FROM campaigns WHERE id = ?', prior.campaign);

// ── A paused campaign ────────────────────────────────────────────────
// UTC, so pictures taken from the demo never show the machine's own time zone.
const tz = 'UTC';
const campaign = createCampaign({
  name: 'Frontend roles',
  config: { ...defaultMatchConfig(null), activeHours: { tz, start: '09:00', end: '18:00' }, budgetUsd: 20, dryRunDays: 2, minScore: 60 },
});
run("UPDATE campaigns SET status = 'paused' WHERE id = ?", campaign.id);
setSetting('ai', { ...getSetting<Record<string, unknown>>('ai', { models: {} }), monthlyBudgetUsd: 20 });

// ── Today's jobs ─────────────────────────────────────────────────────
const now = Date.now();
const midnight = new Date();
midnight.setHours(0, 0, 0, 0);
const span = Math.max(60 * 60_000, Math.min(now - midnight.getTime() - 60_000, 5.5 * 3600_000));
const startAt = now - span;
const iso = (ms: number) => new Date(ms).toISOString();

type Stage = 'found' | 'skipped' | 'scored' | 'selected' | 'writing' | 'written' | 'filling' | 'needs_you' | 'submitted';
const PATH: Stage[] = ['found', 'scored', 'selected', 'writing', 'written', 'filling', 'needs_you'];

const FIRST = ['Copper', 'Juniper', 'Lantern', 'Meridian', 'Pebble', 'Saffron', 'Tidal', 'Willow', 'Granite', 'Marble', 'Heron', 'Foxglove', 'Alder', 'Cinder', 'Moss'];
const SECOND = ['Labs', 'Works', 'Health', 'Freight', 'Studio', 'Systems', 'Goods', 'Analytics', 'Learning', 'Logistics'];
const SET_ASIDE = ['Not remote, or locked to another country', 'Asks for 5+ years in a senior role', 'Applied to this company within the cooldown', 'Posting looks like a reposted ghost job', 'Needs a security clearance'];
const ROLES = ['Frontend Engineer', 'React Developer', 'Web Developer', 'UI Engineer', 'Full-Stack Developer', 'TypeScript Developer', 'Junior Software Engineer', 'Mobile Developer'];

let n = 0;
const insertJob = (title: string, company: string, foundMs: number, score: number | null) => {
  const id = `demo-${String(++n).padStart(3, '0')}`;
  run(
    `INSERT INTO jobs (id, fingerprint, source, url, title, company, location, remote, category, tags, found_at, updated_at, ai_score, ai_grade, ats, sources)
     VALUES (?, ?, 'fixture', ?, ?, ?, 'Remote', 1, 'web', '[]', ?, ?, ?, ?, 'greenhouse', '["greenhouse"]')`,
    id,
    `fp-${id}`,
    `https://jobs.example.net/${id}`,
    title,
    company,
    iso(foundMs),
    iso(foundMs),
    score,
    score === null ? null : score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 55 ? 'C' : 'D',
  );
  return id;
};
const setState = (jobId: string, state: Stage, at: number, lastError: string | null = null) => {
  run('INSERT INTO pipeline (job_id, campaign_id, state, attempts, next_action_at, last_error, updated_at) VALUES (?, ?, ?, 0, NULL, ?, ?)', jobId, campaign.id, state, lastError, iso(at));
  run('INSERT INTO pipeline_log (job_id, ts, from_state, to_state, reason) VALUES (?, ?, NULL, ?, ?)', jobId, iso(at), state, lastError ?? 'Made-up demo step');
};
const addApp = (jobId: string, status: string, at: number, extra: { reason?: string; sentAt?: number } = {}) => {
  const id = `demo-app-${jobId}`;
  run(
    `INSERT INTO applications (id, job_id, subject, cover_letter, status, channel, sent_at, reason, auto, campaign_id, created_at, updated_at)
     VALUES (?, ?, 'Application', 'A made-up letter for the demo.', ?, 'ats', ?, ?, 1, ?, ?, ?)`,
    id,
    jobId,
    status,
    extra.sentAt ? iso(extra.sentAt) : null,
    extra.reason ?? null,
    campaign.id,
    iso(at),
    iso(at),
  );
  return id;
};

// The named jobs from the approved picture.
const named: { title: string; company: string; stage: Stage; score: number }[] = [
  { title: 'Junior Frontend Engineer', company: 'Orbital Maps', stage: 'submitted', score: 88 },
  { title: 'Flutter Developer', company: 'Harbor Grid', stage: 'filling', score: 79 },
  { title: 'Frontend Engineer', company: 'Tessellate Labs', stage: 'needs_you', score: 84 },
  { title: 'React Developer', company: 'Quill Analytics', stage: 'writing', score: 76 },
  { title: 'Web Developer', company: 'Paper Crane', stage: 'selected', score: 71 },
  { title: 'React Developer', company: 'Bramble Commerce', stage: 'needs_you', score: 81 },
  { title: 'Frontend Developer', company: 'Juniper Health', stage: 'written', score: 77 },
  { title: 'UI Engineer', company: 'Heron Studio', stage: 'needs_you', score: 74 },
  { title: 'TypeScript Developer', company: 'Moss Logistics', stage: 'needs_you', score: 73 },
  { title: 'Web Developer', company: 'Cinder Goods', stage: 'selected', score: 69 },
];
for (let i = 0; i < 5; i++) named.push({ title: pick(ROLES), company: `${pick(FIRST)} ${pick(SECOND)}`, stage: 'submitted', score: 75 + Math.floor(rnd() * 15) });

const TOTAL = 214;
const slots = new Map<number, (typeof named)[number]>();
while (slots.size < named.length) {
  const i = 20 + Math.floor(rnd() * (TOTAL - 30));
  if (!slots.has(i)) slots.set(i, named[slots.size]);
}
const ids: Record<string, string> = {};
for (let i = 0; i < TOTAL; i++) {
  const at = startAt + (i / (TOTAL - 1)) * (span - 10 * 60_000);
  const nj = slots.get(i);
  if (nj) {
    const id = insertJob(nj.title, nj.company, at, nj.score);
    ids[nj.company] = id;
    const later = Math.min(now - 60_000, at + 40 * 60_000);
    if (nj.stage === 'submitted') {
      setState(id, 'submitted', later);
      addApp(id, 'sent', later, { sentAt: later });
    } else if (nj.stage === 'needs_you') {
      const captcha = nj.company === 'Bramble Commerce';
      setState(id, 'needs_you', later, captcha ? 'Stopped at a CAPTCHA on the last page' : 'A question the answer bank cannot answer');
      if (captcha) addApp(id, 'needs_you', later, { reason: 'Stopped at a CAPTCHA on the last page. Everything else is filled and checked.' });
    } else {
      setState(id, nj.stage, later);
      if (nj.stage === 'written' || nj.stage === 'filling') addApp(id, 'draft', later);
    }
    continue;
  }
  const r = rnd();
  const scored = r < 0.085;
  const id = insertJob(pick(ROLES), `${pick(FIRST)} ${pick(SECOND)}`, at, scored ? 40 + Math.floor(rnd() * 25) : null);
  const aside = !scored && r < 0.6;
  setState(id, scored ? 'scored' : aside ? 'skipped' : 'found', at + 60_000, aside ? pick(SET_ASIDE) : null);
}

// The lane each sent application went out in: the best-graded by hand, the rest by the bot.
run(
  "UPDATE applications SET lane = CASE WHEN (SELECT ai_score FROM jobs WHERE jobs.id = applications.job_id) >= 85 THEN 'hand' ELSE 'auto' END WHERE id LIKE 'demo-app-%' AND status = 'sent' AND campaign_id = ?",
  campaign.id,
);

// A hand-made draft waiting for approval (no campaign).
const kestrel = insertJob('Junior Full-Stack Developer', 'Kestrel Freight', now - 26 * 3600_000, 82);
run(
  `INSERT INTO applications (id, job_id, subject, cover_letter, status, channel, created_at, updated_at) VALUES (?, ?, 'Application', 'A made-up letter for the demo.', 'draft', 'ats', ?, ?)`,
  `demo-app-${kestrel}`,
  kestrel,
  iso(now - 50 * 60_000),
  iso(now - 50 * 60_000),
);

// One form question, asked by three of the held jobs.
const norm = 'will you now or in the future require visa sponsorship to work in the eu';
for (const [k, company] of ['Tessellate Labs', 'Heron Studio', 'Moss Logistics'].entries()) {
  run(
    "INSERT INTO unknown_questions (id, question_raw, question_norm, job_id, field_kind, options, status, created_at) VALUES (?, ?, ?, ?, 'radio', '[\"Yes\",\"No\"]', 'open', ?)",
    `demo-q-${k}`,
    'Will you now or in the future require visa sponsorship to work in the EU?',
    norm,
    ids[company],
    iso(now - (40 - k * 5) * 60_000),
  );
}

// An interview invite about an application sent last week.
const lattice = insertJob('Frontend Developer', 'Lattice Schools', now - 8 * 86_400_000, 86);
run(
  `INSERT INTO applications (id, job_id, subject, cover_letter, status, channel, sent_at, created_at, updated_at) VALUES (?, ?, 'Application', 'A made-up letter.', 'sent', 'ats', ?, ?, ?)`,
  `demo-app-${lattice}`,
  lattice,
  iso(now - 7 * 86_400_000),
  iso(now - 7 * 86_400_000),
  iso(now - 7 * 86_400_000),
);
run(
  'INSERT INTO inbox_messages (id, message_id, from_addr, subject, received_at, class, application_id, data, handled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)',
  'demo-msg-lattice',
  '<demo-lattice@example.net>',
  'Hiring team <hiring@lattice-schools.example.net>',
  'A short call this week?',
  iso(now - 95 * 60_000),
  'interview_invite',
  `demo-app-${lattice}`,
  JSON.stringify({ summary: 'A 30-minute call this week. Prep plan ready.', company: 'Lattice Schools', role: 'Frontend Developer' }),
);

// A few more replies to applications sent today.
const reply = (key: string, company: string, cls: string, subject: string, summary: string, minutesAgo: number, done: boolean) =>
  run(
    'INSERT INTO inbox_messages (id, message_id, from_addr, subject, received_at, class, application_id, data, handled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)',
    `demo-msg-${key}`,
    `<demo-${key}@example.net>`,
    `Talent <talent@${key}.example.net>`,
    subject,
    iso(now - minutesAgo * 60_000),
    cls,
    ids[company] ? `demo-app-${ids[company]}` : null,
    JSON.stringify({ summary, company, role: named.find((x) => x.company === company)?.title ?? null, done }),
  );
reply('orbital', 'Orbital Maps', 'recruiter_question', 'Quick question about your notice period', 'They ask when you could start. Your answer bank does not say yet.', 40, false);
reply('juniper', 'Juniper Health', 'confirmation_received', 'We received your application', 'An automatic receipt. Nothing to do.', 200, true);
reply('fernhill', 'Fernhill Health', 'rejection', 'Thank you for applying', 'They decided to move forward with other candidates.', 26 * 60, true);

// Letters for the demo, written for the made-up candidate in fixtures/profile from her made-up facts. Nobody real.
const LETTERS: Record<string, string> = {
  'Saltmarsh Learning': `Dear Saltmarsh Learning team,

Your course builder is the part of Saltmarsh I keep coming back to. Teachers in small schools need something that works on a slow connection, and that is the problem I spent my final year on: an offline-first attendance app for rural schools, in React Native and SQLite.

At Tessellate Labs I build React screens on top of services I also look after. Last spring I rewrote our refund screens so a support agent could finish a refund without asking an engineer. Nobody has filed a ticket about them since.

I would like to hear how your team decides what goes into the builder next.

Best regards,
Rania Haroon`,
  'Wren Atlas': `Dear Wren Atlas team,

I built a small React and Leaflet map of city bus stops that about 300 people use each month. Getting the arrival gaps to read clearly on a phone taught me more about map interfaces than any course did.

At Tessellate Labs I work across the stack, but the work I enjoy most is the screen a person actually touches. I own the admin screens for refunds and credit notes, and the API checks behind them.

Your rebuild of the map interface sounds like the right next step for me. Could we talk about what the first months on the team would look like?

Best regards,
Rania Haroon`,
  'Juniper Health': `Dear Juniper Health team,

Clinic staff fill in your intake forms between patients, so every extra click costs someone time. I care about that kind of detail: at Tessellate Labs I cut a nightly reconciliation job from 41 minutes to 6, and the finance team noticed before I told them.

Most of my work is TypeScript on both sides of the API. I build the React screens and the Node.js services behind them, and I write the runbook when something breaks.

I would be glad to show you the admin screens I built for refunds and credit notes.

Best regards,
Rania Haroon`,
};

// Two A-grade jobs in the by-hand lane, written and waiting for the owner: one form filled, one on a site the bot can't open.
const byHand = (title: string, company: string, score: number, how: 'form' | 'paste', pickedHoursAgo: number) => {
  const id = insertJob(title, company, now - (pickedHoursAgo + 1) * 3600_000, score);
  if (how === 'paste') run('UPDATE jobs SET url = ?, ats = NULL WHERE id = ?', `https://www.rozee.pk/job/${id}`, id);
  const at = now - pickedHoursAgo * 3600_000;
  const reason =
    how === 'form'
      ? 'Ready for you: the form is filled and checked. Open the filled form, read it, and press Submit yourself.'
      : "Ready for you: the CV, the letter and the answers are ready to paste. Apply on the site, then press 'I've applied'.";
  setState(id, 'needs_you', at + 30 * 60_000, reason);
  run("UPDATE pipeline SET lane = 'hand', lane_at = ? WHERE job_id = ?", iso(at), id);
  run("INSERT INTO campaign_steps (ts, campaign_id, job_id, step, status, detail) VALUES (?, ?, ?, 'ready', ?, '{}')", iso(at + 30 * 60_000), campaign.id, id, how);
  const appId = addApp(id, 'needs_you', at + 30 * 60_000, { reason });
  const notes = {
    writer: {
      status: 'written',
      shortAnswers: {
        why_company: `${company} builds the kind of product I like working on: small, careful tools people use every day.`,
        notice_period: 'I can start two weeks after an offer.',
      },
      quality: { critic: null, lint: { pass: how === 'form', checks: how === 'form' ? [] : [{ id: 'sentence_spread', pass: false, value: '0.24', target: '0.35' }] }, truth: { pass: true, issues: [] } },
    },
  };
  run(
    "UPDATE applications SET lane = 'hand', channel = ?, subject = ?, cover_letter = ?, notes = ?, answers = ? WHERE id = ?",
    how === 'form' ? 'ats' : 'email',
    `${title} application`,
    LETTERS[company] ?? `Dear ${company} team,\n\nA made-up letter for the demo.\n\nBest regards`,
    JSON.stringify(notes),
    JSON.stringify(how === 'form' ? [{ label: 'Years of React', value: '3', source: 'profile' }] : []),
    appId,
  );
  return id;
};
const wren = byHand('Senior-track Frontend Engineer', 'Wren Atlas', 90, 'form', 9);

// Works with career-ops: a copy of the stand-in folder (fixtures/careerops, made up), switched on, and a made-up review of
// the Wren Atlas job, so the Deep review column and tab have something to show.
{
  const { default: fs } = await import('node:fs');
  const { default: path } = await import('node:path');
  const { ROOT, DATA_DIR } = await import('../server/config.ts');
  const folder = path.join(DATA_DIR, 'careerops-demo');
  fs.rmSync(folder, { recursive: true, force: true });
  fs.cpSync(path.join(ROOT, 'fixtures', 'careerops'), folder, { recursive: true });
  setSetting('careerops', { enabled: true, folder, dataFolder: '', cli: 'claude', dailyReviews: 5 });
  const report = path.join(folder, 'reports', '003-wren-atlas-2026-11-21.md');
  fs.writeFileSync(
    report,
    [
      '# Evaluation: Wren Atlas — Senior-track Frontend Engineer',
      '',
      '**Date:** 2026-11-21',
      `**URL:** https://jobs.example.net/${wren}`,
      '**Archetype:** Frontend / design systems',
      '**Score:** 4.4/5',
      '**Decision:** Apply',
      '**Legitimacy:** High Confidence',
      '',
      '## Verdict (lead)',
      '',
      'A made-up demo report. A strong fit: a small team rebuilding its map interface wants someone who has shipped accessible React components to real users.',
      '',
    ].join('\n'),
  );
  run('DELETE FROM career_ops_reviews');
  run(
    `INSERT INTO career_ops_reviews (job_id, score, legitimacy, decision, archetype, summary, contact_note, report_path, version, reviewed_at) VALUES (?, 4.4, 'High Confidence', 'Apply', 'Frontend / design systems', ?, ?, ?, '1.40.0', ?)`,
    wren,
    'A strong fit: a small team rebuilding its map interface wants someone who has shipped accessible React components to real users. The posting is fresh and names the team lead.',
    'Hi Sam, I saw the frontend role on the maps team. I rebuilt a booking form for screen-reader users last year and would like to hear how your team works.',
    report,
    new Date().toISOString(),
  );
}
byHand('Frontend Developer', 'Saltmarsh Learning', 86, 'paste', 30);

// The written draft waiting its turn gets a real-looking letter too.
if (ids['Juniper Health']) run("UPDATE applications SET subject = 'Frontend Developer application', cover_letter = ? WHERE job_id = ?", LETTERS['Juniper Health'], ids['Juniper Health']);

// Where today's sent jobs came from, so the Results view reads like a real week (made-up, deterministic).
run(
  "UPDATE jobs SET source = CASE CAST(substr(id, 6) AS INTEGER) % 3 WHEN 0 THEN 'greenhouse' WHEN 1 THEN 'lever' ELSE 'ashby' END WHERE id LIKE 'demo-%' AND source = 'fixture'",
);
run("UPDATE jobs SET source = 'rozee' WHERE url LIKE 'https://www.rozee.pk/%' AND id LIKE 'demo-%'");

// The writing rulebook: two phrases the owner banned, and one the app learned from two edited letters.
setSetting('writing.rules', {
  off: [],
  banned: [
    { phrase: 'hit the ground running', at: iso(now - 5 * 86_400_000), from: 'you' },
    { phrase: 'fast-paced environment', at: iso(now - 3 * 86_400_000), from: 'you' },
  ],
  dismissed: [],
});
run("DELETE FROM edit_phrases WHERE application_id LIKE 'demo-%'");
for (const appId of ['demo-edit-1', 'demo-edit-2']) run("INSERT OR IGNORE INTO edit_phrases (phrase, application_id, at) VALUES ('proven track record', ?, ?)", appId, iso(now - 86_400_000));

// Spend: some today, the rest earlier this month.
const usage: number[] = [];
const spend = (ms: number, task: string, cost: number) => {
  run('INSERT INTO ai_usage (ts, task, model, input_tokens, output_tokens, cost_usd, campaign_id) VALUES (?, ?, ?, 1000, 400, ?, ?)', iso(ms), task, 'claude-sonnet-5-5', cost, campaign.id);
  usage.push(get<{ id: number }>('SELECT last_insert_rowid() AS id')!.id);
};
for (const c of [0.42, 0.61, 0.33, 0.46]) spend(startAt + rnd() * span, 'writer', c);
const monthStart = new Date();
monthStart.setUTCDate(1);
monthStart.setUTCHours(0, 0, 0, 0);
if (midnight.getTime() - monthStart.getTime() > 86_400_000) spend(monthStart.getTime() + 3600_000, 'match', 9.58);

// Recent events, oldest first.
const events: number[] = [];
const event = (ms: number, kind: string, message: string, jobId: string | null = null) => {
  run('INSERT INTO events (ts, kind, job_id, message) VALUES (?, ?, ?, ?)', iso(ms), kind, jobId, message);
  events.push(get<{ id: number }>('SELECT last_insert_rowid() AS id')!.id);
};
event(now - 95 * 60_000, 'inbox', 'Lattice Schools replied: an interview invite', lattice);
event(now - 70 * 60_000, 'scout', 'Scouted 52,300 postings, 214 new');
event(now - 52 * 60_000, 'writer', 'Wrote the application for Frontend Developer at Juniper Health', ids['Juniper Health']);
event(now - 30 * 60_000, 'filter', 'Set aside 183 jobs: not remote, or locked to another country');
setSetting('demo.rows', { events, usage, campaign: campaign.id });

console.log(`demo-seed: ${TOTAL} jobs found today, 2 by hand, 1 draft, 3 questions, 1 reply, campaign "${campaign.name}" (paused).`);

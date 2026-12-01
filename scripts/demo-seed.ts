/**
 * Fills a scratch install with a made-up day, so the Tally screens can be checked by eye:
 * jobs found today at every stage, a form question shared by three jobs, a CAPTCHA,
 * a draft to approve, an interview reply, spend and recent events. Every company and
 * person here is invented.
 *
 *   TALLY_DATA_DIR=<scratch folder> npx tsx scripts/demo-seed.ts
 *
 * It refuses to run without TALLY_DATA_DIR, or against a real install's data folder.
 * Running it again replaces the previous demo rows (ids start with "demo-"), with times moved to today.
 * The demo campaign is left paused so the engine does no work on it.
 */
import { envVar } from '../server/env.ts';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDirEnv = envVar('DATA_DIR');
const target = dataDirEnv ? path.resolve(dataDirEnv) : null;
const forbidden = [path.join(root, 'data'), path.resolve(root, '..', 'JobHunt', 'data')].map((p) => p.toLowerCase());
if (!target || forbidden.includes(target.toLowerCase())) {
  console.error('demo-seed: set TALLY_DATA_DIR to a scratch folder (never a real install). Nothing was written.');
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
// ── Leads (design/renders/leads/) ────────────────────────────────────
// Sixteen made-up companies at every step: drafts to read, follow-ups due, one reply, sends, one waiting for a public
// address, skips. Every address is on a made-up .example domain; every fact is the demo candidate's (fixtures/profile).
{
  // The lead emails are written from profile facts: give the scratch install the demo candidate when it has none.
  if (!get('SELECT 1 FROM profile WHERE id = 1')) {
    const { seedProfile } = await import('./e2e/seed.ts');
    seedProfile();
  }
  // The owner's mailbox, made up. Replay mode (dev-sample) never sends mail, so Send there says so instead.
  if (!getSetting('smtp', null)) {
    setSetting('smtp', { host: 'smtp.haroon.example', port: 587, secure: false, user: 'rania@haroon.example', from: 'rania@haroon.example', bccSelf: false });
    const { setSecret } = await import('../server/security/vault.ts');
    try {
      setSecret('smtp_password', 'demo-only-not-a-password');
    } catch {
      /* no vault key: the panel then says no mailbox is connected */
    }
  }
  const cfg = JSON.parse(get<{ config: string }>('SELECT config FROM campaigns WHERE id = ?', campaign.id)!.config);
  cfg.leads = { enabled: true, perDay: 10, followUpDays: 7, signals: { roles_growth: true, news: true, yc: true, hn: true, field_roles: false } };
  run('UPDATE campaigns SET config = ? WHERE id = ?', JSON.stringify(cfg), campaign.id);

  run("DELETE FROM leads WHERE id LIKE 'demo-lead-%'");
  const D = 86_400_000;
  const { companyNameKey: key } = await import('../server/match/companies.ts');
  type Sig = { kind: string; title: string; detail: string; source: string; url: string | null; daysAgo: number };
  type Mail = { kind: 'first' | 'follow_up'; status: 'draft' | 'sent'; subject: string; body: string; facts: { factId: string; kind: string; phrase: string; text: string; source: string }[]; sentDaysAgo?: number; sentMinutesAgo?: number };
  let n = 0;
  const lead = (o: {
    company: string;
    domain: string;
    blurb: string;
    why: string;
    state: 'new' | 'waiting' | 'draft' | 'sent' | 'replied' | 'skipped';
    foundDaysAgo: number;
    contact?: { email: string; name: string; url: string | null; where: string; kind: 'site' | 'posting' } | null;
    signals: Sig[];
    mails?: Mail[];
    skip?: string;
    reply?: { class: string; daysAgo: number };
  }) => {
    const id = `demo-lead-${++n}`;
    const found = iso(now - o.foundDaysAgo * D);
    run(
      `INSERT INTO leads (id, campaign_id, company, company_key, domain, blurb, why, state, contact_email, contact_name, contact_url, contact_where, contact_kind, contact_checked_at, skip_reason, reply_class, replied_at, found_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      campaign.id,
      o.company,
      key(o.company),
      o.domain,
      o.blurb,
      o.why,
      o.state,
      o.contact?.email ?? null,
      o.contact?.name ?? null,
      o.contact?.url ?? null,
      o.contact?.where ?? null,
      o.contact?.kind ?? null,
      o.contact?.kind === 'site' || o.state === 'waiting' ? iso(now - o.foundDaysAgo * D + 3600_000) : null,
      o.skip ?? null,
      o.reply?.class ?? null,
      o.reply ? iso(now - o.reply.daysAgo * D) : null,
      found,
      found,
    );
    o.signals.forEach((s, i) =>
      run('INSERT INTO lead_signals (id, lead_id, kind, title, detail, source, url, at, job_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)', `${id}-s${i}`, id, s.kind, s.title, s.detail, s.source, s.url, iso(now - s.daysAgo * D)),
    );
    (o.mails ?? []).forEach((m, i) => {
      const sentAt = m.status === 'sent' ? iso(m.sentMinutesAgo !== undefined ? now - m.sentMinutesAgo * 60_000 : now - (m.sentDaysAgo ?? 1) * D) : null;
      const created = iso(now - o.foundDaysAgo * D + 2 * 3600_000 + i * 60_000);
      run(
        `INSERT INTO lead_emails (id, lead_id, kind, status, to_addr, subject, body, original, facts, signals, message_id, sent_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        `${id}-m${i}`,
        id,
        m.kind,
        m.status,
        o.contact?.email ?? null,
        m.subject,
        m.body,
        m.body,
        JSON.stringify(m.facts),
        JSON.stringify(o.signals.slice(0, 2).map((_, j) => `${id}-s${j}`)),
        m.status === 'sent' ? `<${id}-m${i}@haroon.example>` : null,
        sentAt,
        created,
        created,
      );
    });
  };
  const fact = (factId: string, kind: string, phrase: string, text: string) => ({ factId, kind, phrase, text, source: 'Your CV, Tessellate Labs' });
  const F_STACK = fact('f-tess-invoicing', 'achievement', 'the Node.js services behind them', 'Built and maintain the invoicing service (Node.js, TypeScript, PostgreSQL) that issues about 9,000 invoices a month for the company\'s logistics clients.');
  const F_RECON = fact('f-tess-recon', 'metric', 'cut a nightly reconciliation job from 41 minutes to 6', 'Cut the nightly reconciliation job from 41 minutes to 6 by replacing row-by-row updates with set-based SQL and adding two partial indexes.');
  const F_REACT = fact('f-tess-react', 'achievement', 'built the admin screens for refunds and credit notes', 'Built the React (TypeScript) admin screens for refunds and credit notes, including role-based access checks on the API side.');
  const note = (company: string, opening: string, close: string) =>
    `Hello ${company} team,\n\n${opening}\n\nI build React and TypeScript screens and the Node.js services behind them. At Tessellate Labs I cut a nightly reconciliation job from 41 minutes to 6, and I built the admin screens for refunds and credit notes.\n\n${close}\n\nRania Haroon`;
  const facts3 = [F_STACK, F_RECON, F_REACT];
  const draft = (subject: string, body: string): Mail => ({ kind: 'first', status: 'draft', subject, body, facts: facts3 });
  const sentMail = (subject: string, body: string, when: { days?: number; minutes?: number }): Mail => ({ kind: 'first', status: 'sent', subject, body, facts: facts3, sentDaysAgo: when.days, sentMinutesAgo: when.minutes });
  const site = (email: string, name: string, domain: string, page = 'careers', where = 'their careers page') => ({ email, name, url: `https://${domain}/${page}`, where, kind: 'site' as const });
  const ASK = 'Your open roles ask for more years than I have, so I am writing instead of applying. If you open a frontend seat below senior, I would be glad to show you that work.';

  lead({
    company: 'Wren Atlas',
    domain: 'wrenatlas.example',
    blurb: 'maps for delivery fleets, remote',
    why: 'Wren Atlas is adding frontend people and just launched a new product. Your React and TypeScript work is in their field, but none of their roles matches your two years. That makes it a lead, not an application.',
    state: 'draft',
    foundDaysAgo: 1,
    contact: { ...site('careers@wrenatlas.example', 'Hiring team', 'wrenatlas.example'), where: 'their careers page, at the foot of the page' },
    signals: [
      { kind: 'roles_growth', title: '5 frontend roles open, up from 2', detail: 'Their careers board listed 2 frontend roles at one check and 5 at the last.', source: 'Careers board', url: 'https://wrenatlas.example/careers', daysAgo: 2 },
      { kind: 'news', title: 'Launched route planning for small fleets', detail: 'Announced on November 14 as a new product for fleets under 20 vehicles.', source: 'Public news', url: 'https://fleetweekly.example/wren-atlas-launch', daysAgo: 9 },
      { kind: 'field_roles', title: 'Roles in your field, none an exact match', detail: 'Senior Frontend Engineer and Design Engineer both ask for 5 years. You have 2.', source: 'Their postings', url: 'https://wrenatlas.example/careers/senior-frontend', daysAgo: 2 },
    ],
    mails: [
      draft(
        'Frontend work on your route planner',
        note('Wren Atlas', 'Your careers page at Wren Atlas went from two frontend roles to five this month, and you launched route planning for small fleets on November 14. That reads like more screens to build than hands to build them.', ASK),
      ),
    ],
  });
  lead({
    company: 'Saltmarsh Learning',
    domain: 'saltmarsh.example',
    blurb: 'course builder for schools, remote',
    why: 'Saltmarsh Learning raised a seed round to grow its course builder. None of its open roles is an exact match for you, so this is a short note, not an application.',
    state: 'draft',
    foundDaysAgo: 1,
    contact: site('founders@saltmarsh.example', 'Founders', 'saltmarsh.example', 'about', 'their about page'),
    signals: [{ kind: 'news', title: 'Raised a seed round to grow its course builder', detail: 'A seed round to hire for the course builder.', source: 'Public news', url: 'https://edtechbrief.example/saltmarsh-seed', daysAgo: 4 }],
    mails: [draft('Building the Saltmarsh Learning course builder', note('Saltmarsh Learning', 'Saltmarsh Learning raised a seed round to grow its course builder, which usually means more screens than people to build them.', ASK))],
  });
  lead({
    company: 'Juniper Health',
    domain: 'juniperhealth.example',
    blurb: 'clinic intake forms, remote',
    why: 'Juniper Health asked for React developers in a "Who is hiring" post. The post asks for more years than you have, so this is a short note, not an application.',
    state: 'draft',
    foundDaysAgo: 2,
    contact: { email: 'eng@juniperhealth.example', name: 'Engineering lead', url: 'https://news.ycombinator.com/item?id=demo-juniper', where: 'in the post', kind: 'posting' },
    signals: [{ kind: 'hn', title: 'Asked for React developers in a "Who is hiring" post', detail: 'They posted in Hacker News\' "Who is hiring" thread this month.', source: '"Who is hiring"', url: 'https://news.ycombinator.com/item?id=demo-juniper', daysAgo: 2 }],
    mails: [draft('React help with Juniper Health intake forms', note('Juniper Health', 'Juniper Health asked for React developers in this month\'s "Who is hiring" thread.', ASK))],
  });
  lead({
    company: 'Harbor Grid',
    domain: 'harborgrid.example',
    blurb: 'energy dashboards, remote',
    why: 'Harbor Grid is in the current Y Combinator batch and is building a web app. None of its open roles is an exact match for you, so this is a short note, not an application.',
    state: 'draft',
    foundDaysAgo: 2,
    contact: site('hello@harborgrid.example', 'Founders', 'harborgrid.example', 'contact', 'their contact page'),
    signals: [{ kind: 'yc', title: 'In the current Y Combinator batch, building a web app', detail: 'Listed with Y Combinator startups this batch.', source: 'Y Combinator directory', url: 'https://www.workatastartup.com/companies/harbor-grid-demo', daysAgo: 5 }],
    mails: [draft('Web app help at Harbor Grid', note('Harbor Grid', 'Harbor Grid is in the current Y Combinator batch and building its web app.', ASK))],
  });
  lead({
    company: 'Tesselate Labs',
    domain: 'tesselate.example',
    blurb: 'design tools, remote',
    why: 'Tesselate Labs has 3 roles in your field, none an exact match. This is a short note, not an application.',
    state: 'sent',
    foundDaysAgo: 9,
    contact: site('jobs@tesselate.example', 'Hiring team', 'tesselate.example'),
    signals: [{ kind: 'field_roles', title: '3 roles in your field, none an exact match', detail: 'Three frontend roles, each asking for 4 or more years.', source: 'Careers board', url: 'https://tesselate.example/careers', daysAgo: 9 }],
    mails: [sentMail('Frontend help at Tesselate Labs', note('Tesselate Labs', 'Tesselate Labs has three frontend roles open, each a level above mine.', ASK), { days: 8 })],
  });
  lead({
    company: 'Paper Crane',
    domain: 'papercrane.example',
    blurb: 'print-on-demand shop, remote',
    why: 'Paper Crane launched a storefront builder this month. None of its open roles is an exact match for you, so this is a short note, not an application.',
    state: 'sent',
    foundDaysAgo: 10,
    contact: { email: 'eng@papercrane.example', name: 'Engineering lead', url: 'https://papercrane.example/jobs/backend', where: 'in their posting', kind: 'posting' },
    signals: [{ kind: 'news', title: 'Launched a storefront builder this month', detail: 'A storefront builder for print-on-demand sellers.', source: 'Public news', url: 'https://shopwire.example/paper-crane-storefront', daysAgo: 11 }],
    mails: [sentMail('Storefront screens at Paper Crane', note('Paper Crane', 'Paper Crane launched a storefront builder this month.', ASK), { days: 9 })],
  });
  lead({
    company: 'Lattice Schools',
    domain: 'latticeschools.example',
    blurb: 'school timetables, remote',
    why: 'Lattice Schools doubled its open engineering roles. None was an exact match for you, so this was a short note, not an application.',
    state: 'replied',
    foundDaysAgo: 11,
    contact: site('careers@latticeschools.example', 'Hiring team', 'latticeschools.example'),
    signals: [{ kind: 'roles_growth', title: 'Engineering team doubled its open roles', detail: 'Their careers board listed 3 engineering roles at one check and 6 at the next.', source: 'Careers board', url: 'https://latticeschools.example/careers', daysAgo: 13 }],
    mails: [sentMail('Frontend help at Lattice Schools', note('Lattice Schools', 'Lattice Schools doubled its open engineering roles this month.', ASK), { days: 6 })],
    reply: { class: 'interview_invite', daysAgo: 0.1 },
  });
  lead({
    company: 'Marble Goods',
    domain: 'marblegoods.example',
    blurb: 'homeware shop, remote',
    why: 'Marble Goods is hiring in a "Who is hiring" post for React and Node. The post asks for more years than you have, so this is a short note, not an application.',
    state: 'sent',
    foundDaysAgo: 3,
    contact: { email: 'jobs@marblegoods.example', name: 'Founders', url: 'https://news.ycombinator.com/item?id=demo-marble', where: 'in the post', kind: 'posting' },
    signals: [{ kind: 'hn', title: 'Hiring in a "Who is hiring" post, React and Node', detail: 'They posted in Hacker News\' "Who is hiring" thread this month.', source: '"Who is hiring"', url: 'https://news.ycombinator.com/item?id=demo-marble', daysAgo: 3 }],
    mails: [sentMail('React and Node help at Marble Goods', note('Marble Goods', 'Marble Goods asked for React and Node developers in this month\'s "Who is hiring" thread.', ASK), { days: 2 })],
  });
  lead({
    company: 'Cobalt Rail',
    domain: 'cobaltrail.example',
    blurb: 'freight booking, remote',
    why: 'Cobalt Rail went from 1 engineering role to 4. None is an exact match for you, so this is a short note, not an application.',
    state: 'sent',
    foundDaysAgo: 4,
    contact: site('careers@cobaltrail.example', 'Hiring team', 'cobaltrail.example'),
    signals: [{ kind: 'roles_growth', title: '4 engineering roles open, up from 1', detail: 'Their careers board listed 1 engineering role at one check and 4 at the last.', source: 'Careers board', url: 'https://cobaltrail.example/careers', daysAgo: 6 }],
    mails: [sentMail('Booking screens at Cobalt Rail', note('Cobalt Rail', 'Cobalt Rail went from one engineering role to four this month.', ASK), { days: 3 })],
  });
  lead({
    company: 'Quill Analytics',
    domain: 'quillanalytics.example',
    blurb: 'reports for small shops, remote',
    why: 'Quill Analytics raised a Series A and is hiring across engineering. None of its open roles is an exact match for you, so this is a short note, not an application.',
    state: 'new',
    foundDaysAgo: 0,
    contact: site('jobs@quillanalytics.example', 'Hiring team', 'quillanalytics.example'),
    signals: [{ kind: 'news', title: 'Raised a Series A, hiring across engineering', detail: 'A Series A, with hiring across engineering named as the plan.', source: 'Public news', url: 'https://startupledger.example/quill-series-a', daysAgo: 1 }],
  });
  lead({
    company: 'Kestrel Freight',
    domain: 'kestrelfreight.example',
    blurb: 'shipment tracking, remote',
    why: 'Kestrel Freight has 2 roles in your field, none an exact match. It prints no public address yet, so it waits.',
    state: 'waiting',
    foundDaysAgo: 0,
    contact: null,
    signals: [{ kind: 'field_roles', title: '2 roles in your field, none an exact match', detail: 'Frontend Engineer and Platform Engineer, both asking for 5 years.', source: 'Careers board', url: 'https://kestrelfreight.example/careers', daysAgo: 1 }],
  });
  lead({
    company: 'Bramble Commerce',
    domain: 'bramble.example',
    blurb: 'checkout tools, remote',
    why: 'Bramble Commerce is in the current Y Combinator batch. You skipped it.',
    state: 'skipped',
    foundDaysAgo: 4,
    contact: site('hello@bramble.example', 'Founders', 'bramble.example', 'contact', 'their contact page'),
    signals: [{ kind: 'yc', title: 'In the current Y Combinator batch', detail: 'Listed with Y Combinator startups this batch.', source: 'Y Combinator directory', url: 'https://www.workatastartup.com/companies/bramble-demo', daysAgo: 5 }],
    skip: 'Checkout tools are far from my field',
  });
  // Today's three sends, and one more skip: the rows under "Show 4 more".
  for (const [i, [company, domain, blurb]] of [
    ['Alder Studio', 'alderstudio.example', 'booking pages for gyms, remote'],
    ['Moss Systems', 'moss.example', 'inventory for cafes, remote'],
    ['Heron Logistics', 'heronlogistics.example', 'route sheets for couriers, remote'],
  ].entries()) {
    lead({
      company,
      domain,
      blurb,
      why: `${company} went from 2 open roles to 4. None is an exact match for you, so this is a short note, not an application.`,
      state: 'sent',
      foundDaysAgo: 5 + i,
      contact: site(`careers@${domain}`, 'Hiring team', domain),
      signals: [{ kind: 'roles_growth', title: '4 roles open, up from 2', detail: 'Their careers board listed 2 open roles at one check and 4 at the last.', source: 'Careers board', url: `https://${domain}/careers`, daysAgo: 2 }],
      mails: [sentMail(`Frontend help at ${company}`, note(company, `${company} went from two open roles to four this month.`, ASK), { minutes: 40 + i * 70 })],
    });
  }
  lead({
    company: 'Cinder Works',
    domain: 'cinderworks.example',
    blurb: 'quotes for builders, remote',
    why: 'Cinder Works launched a quoting app. You said "Not this company".',
    state: 'skipped',
    foundDaysAgo: 6,
    contact: site('hello@cinderworks.example', 'Team', 'cinderworks.example', 'contact', 'their contact page'),
    signals: [{ kind: 'news', title: 'Launched a quoting app for builders', detail: 'A quoting app for small building firms.', source: 'Public news', url: 'https://buildnews.example/cinder-quotes', daysAgo: 7 }],
    skip: 'Not this company',
  });
  run('INSERT OR IGNORE INTO lead_blocks (company_key, company, at) VALUES (?, ?, ?)', key('Cinder Works'), 'Cinder Works', iso(now - 5 * D));
  // The last pass's set-asides, each with its reason.
  setSetting(
    'leads.notAFit',
    [
      ['Pebble Health', 'Applied to Pebble Health on an earlier day, inside the 90-day gap between contacts.'],
      ['Granite Freight', 'An application to Granite Freight is under way.'],
      ['Tidal Systems', 'Applied to Tidal Systems on an earlier day, inside the 90-day gap between contacts.'],
      ['Foxglove Goods', 'You said "Not this company".'],
      ['Copper Analytics', 'An application to Copper Analytics is under way.'],
      ['Meridian Works', 'Applied to Meridian Works on an earlier day, inside the 90-day gap between contacts.'],
    ].map(([company, reason]) => ({ company, reason, at: iso(now - 3600_000) })),
  );
}
event(now - 60 * 60_000, 'leads', 'Lattice Schools replied to your lead email: wants a call');
event(now - 12 * 60_000, 'leads', 'Drafted an email to Wren Atlas, a lead: 5 frontend roles open');
setSetting('demo.rows', { events, usage, campaign: campaign.id });

console.log(`demo-seed: ${TOTAL} jobs found today, 2 by hand, 1 draft, 3 questions, 1 reply, 16 leads, campaign "${campaign.name}" (paused).`);

import assert from 'node:assert/strict';
import type { Harness } from '../lib/harness.ts';

/**
 * Leads: cold emails to companies that look like they are hiring. Public addresses only (never guessed), sourced reasons
 * only, real facts only, nothing sent without the owner's Send, a daily cap apart from applications, a 90-day company
 * cooldown both ways, one follow-up, "Not this company", replies to Replied, a results lane, and the writing-rules gate.
 * Offline: the writer is a fake, the mailbox is a fake, the web pages are strings. Made-up companies only (.example).
 */
export default async function e1Leads({ check, section }: Harness) {
  const { run, now, all, get } = await import('../../server/db.ts');
  const { seedScenario, factIdOf } = await import('../../server/writer/fixtures.ts');
  const C = await import('../../server/campaign/campaigns.ts');
  const { setKillState } = await import('../../server/campaign/kill.ts');
  const { setPlainSender } = await import('../../server/services/mailer.ts');
  const store = await import('../../server/leads/store.ts');
  const { discoverLeads } = await import('../../server/leads/discover.ts');
  const { addressesOnPage, checkContact, findOnSite } = await import('../../server/leads/contact.ts');
  const { writeLeadEmail, editLeadEmail } = await import('../../server/leads/draft.ts');
  const { sendLeadEmail } = await import('../../server/leads/send.ts');
  const { skipLead, notThisCompany, matchLeadReply } = await import('../../server/leads/actions.ts');
  const { leadsPass } = await import('../../server/leads/worker.ts');
  const { recentSubmissions, activityFor, byCompany } = await import('../../server/match/companies.ts');
  const { uniquenessProblem } = await import('../../server/campaign/worker.ts');
  const { resultsView } = await import('../../server/routes/results.ts');
  const { processRaw } = await import('../../server/inbox/pipeline.ts');
  const { setInboxDeps } = await import('../../server/inbox/deps.ts');
  type WriterAi = import('../../server/writer/ai.ts').WriterAi;

  seedScenario({ state: 'none' });
  setKillState(null);
  const DAY = 86_400_000;
  const tag = Math.random().toString(36).slice(2, 7);
  const uid = (p: string) => `${p}-${tag}-${Math.random().toString(36).slice(2, 7)}`;

  // The owner's mailbox, faked: every call recorded, nothing leaves the machine.
  const sent: { to: string; subject: string; inReplyTo?: string | null }[] = [];
  const restoreMail = setPlainSender(async (m) => {
    sent.push({ to: m.to, subject: m.subject, inReplyTo: m.inReplyTo });
    return `<lead-${sent.length}-${tag}@mail.example>`;
  });

  const cfg = (leads: Record<string, unknown>) => ({
    startsAt: new Date(Date.now() - DAY).toISOString(),
    endsAt: new Date(Date.now() + 30 * DAY).toISOString(),
    roles: ['Backend Developer'],
    categories: ['software'],
    locations: ['Remote'],
    remoteOnly: false,
    stretchLevel: 'balanced',
    minScore: 60,
    dailyCap: 10,
    companyCooldownDays: 30,
    activeHours: { tz: 'UTC', start: '00:00', end: '00:00' },
    pacingMinutes: { min: 1, max: 2 },
    budgetUsd: 0,
    dryRunDays: 0,
    channels: { email: true, forms: true, agent: true },
    sources: {},
    leads,
  });
  const camp = C.createCampaign({ name: uid('Leads'), config: cfg({ enabled: true, perDay: 2, followUpDays: 7 }) });
  run("UPDATE campaigns SET status = 'active' WHERE id = ?", camp.id);
  const leadsCfg = { categories: ['software'], minScore: 60, leads: store.leadsConfigFor(camp.id) };

  /** A job the scout found (the record a lead's reason points to). */
  const job = (o: { company: string; source: string; title?: string; email?: string | null; url?: string; tags?: string[]; desc?: string; companyId?: string | null; score?: number | null; state?: string }) => {
    const id = uid('e1job');
    const ts = now();
    run(
      `INSERT INTO jobs (id, fingerprint, source, url, title, company, company_id, location, remote, category, description_text, tags, found_at, posted_at, updated_at, apply_email, ai_score)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Remote', 1, 'software', ?, ?, ?, ?, ?, ?, ?)`,
      id,
      id,
      o.source,
      o.url ?? `https://jobs.example.com/${id}`,
      o.title ?? 'Backend Developer',
      o.company,
      o.companyId ?? null,
      o.desc ?? '',
      JSON.stringify(o.tags ?? []),
      ts,
      ts,
      ts,
      o.email ?? null,
      o.score ?? null,
    );
    if (o.state) run('INSERT INTO pipeline (job_id, campaign_id, state, updated_at) VALUES (?, ?, ?, ?)', id, camp.id, o.state, ts);
    return id;
  };
  /** A registry company with a careers board that grew between two checks. */
  const company = (o: { name: string; domain: string; open?: number; prev?: number; signals?: unknown[] }) => {
    const id = uid('e1co');
    run(
      `INSERT INTO companies (id, name, domain, ats, ats_token, careers_url, discovered_via, status, last_checked_at, open_roles, prev_open_roles, signals)
       VALUES (?, ?, ?, NULL, NULL, ?, 'fixture', 'active', ?, ?, ?, ?)`,
      id,
      o.name,
      o.domain,
      `https://${o.domain}/careers`,
      now(),
      o.open ?? null,
      o.prev ?? null,
      JSON.stringify(o.signals ?? []),
    );
    return id;
  };
  const leadFor = (name: string) => get<{ id: string; state: string; contact_email: string | null }>('SELECT id, state, contact_email FROM leads WHERE company_key = ?', store.companyKeyOf(name));

  // The writer, faked: a good email built from two real facts, unless a test asks for something else.
  const F1 = factIdOf("Built the store's bookkeeping API in Go and PostgreSQL, replacing a paper ledger across two branches.");
  const F2 = factIdOf('Cut month-end closing from 3 days to 2 hours by automating reconciliation.');
  const goodBody = (company: string) =>
    `Hello ${company} team,\n\n${company} posted more backend roles this month, and I would like to help with that work.\n\nI built the store's bookkeeping API in Go and PostgreSQL, replacing a paper ledger across two branches. Automating reconciliation cut month-end closing from 3 days to 2 hours.\n\nNone of your open roles is at my level, so I am sending a note instead of an application. If you open a junior backend seat, I would be glad to show you that work.\n\nAyesha Khan`;
  const good = (company: string) => ({
    subject: `Backend help at ${company}`,
    body: goodBody(company),
    facts: [
      { id: F1, phrase: "built the store's bookkeeping API in Go and PostgreSQL" },
      { id: F2, phrase: 'cut month-end closing from 3 days to 2 hours' },
    ],
    signals: [],
  });
  let script: ((label: string, content: string) => unknown) | null = null;
  const calls: string[] = [];
  const ai: WriterAi = {
    async ask(o) {
      calls.push(o.label);
      const company = /Company: (.+)/.exec(String(o.content))?.[1] ?? 'Them';
      const out = script ? script(o.label, String(o.content)) : good(company);
      return o.schema.parse(out);
    },
  };

  // Their own web pages, as strings: no network.
  const pages: Record<string, string> = {};
  const fetchText = async (url: string) => {
    if (url in pages) return pages[url];
    throw new Error('HTTP 404');
  };

  section('E1 leads: reasons, addresses, drafts and sending');

  await check('a lead comes only from sourced records: careers-board growth, a YC listing, a "Who is hiring" post, news with its URL', () => {
    const grow = company({ name: `Wren Atlas ${tag}`, domain: `wrenatlas-${tag}.example`, open: 5, prev: 2 });
    job({ company: `Wren Atlas ${tag}`, source: 'greenhouse', companyId: grow });
    job({ company: `Harbor Grid ${tag}`, source: 'ycombinator', tags: ['yc', 'yc-w26'], desc: `Backend Developer at Harbor Grid (YC W26).\nEnergy dashboards for small utilities\nFull-time`, url: `https://www.workatastartup.com/jobs/${tag}1` });
    job({ company: `Juniper Health ${tag}`, source: 'hackernews', email: `jobs@juniper-${tag}.example`, url: `https://news.ycombinator.com/item?id=${tag}2` });
    // News without the article's URL is never shown; with it, it is.
    company({ name: `Quiet Funding ${tag}`, domain: `quietfunding-${tag}.example`, signals: [{ type: 'funding', at: now(), detail: 'Quiet Funding raised a seed round' }] });
    job({ company: `Quiet Funding ${tag}`, source: 'lever' });
    company({ name: `Saltmarsh ${tag}`, domain: `saltmarsh-${tag}.example`, signals: [{ type: 'funding', at: now(), detail: 'Saltmarsh raised a seed round to grow its course builder', url: `https://news.example/saltmarsh-${tag}` }] });

    discoverLeads({ id: camp.id, config: leadsCfg });
    const wren = leadFor(`Wren Atlas ${tag}`)!;
    const sig = store.signalsFor(wren.id);
    assert.equal(sig[0].kind, 'roles_growth');
    assert.equal(sig[0].title, '5 roles open, up from 2');
    assert.equal(sig[0].source, 'Careers board');
    assert.equal(sig[0].url, `https://wrenatlas-${tag}.example/careers`);
    assert.ok(sig[0].at, 'dated');

    const harbor = store.signalsFor(leadFor(`Harbor Grid ${tag}`)!.id);
    assert.equal(harbor[0].source, 'Y Combinator directory');
    assert.match(harbor[0].title, /W26 batch/);
    assert.equal(store.getLead(leadFor(`Harbor Grid ${tag}`)!.id)!.blurb, 'Energy dashboards for small utilities, remote');

    const juniper = leadFor(`Juniper Health ${tag}`)!;
    assert.equal(store.signalsFor(juniper.id)[0].source, '"Who is hiring"');
    assert.equal(juniper.contact_email, `jobs@juniper-${tag}.example`, 'the address printed in the post');

    assert.equal(leadFor(`Quiet Funding ${tag}`), undefined, 'news with no URL is not a reason');
    const salt = store.signalsFor(leadFor(`Saltmarsh ${tag}`)!.id);
    assert.equal(salt[0].kind, 'news');
    assert.equal(salt[0].url, `https://news.example/saltmarsh-${tag}`);
  });

  await check('addresses come only from the company\'s own pages or postings, never guessed', async () => {
    const domain = `wrenatlas-${tag}.example`;
    pages[`https://${domain}/careers`] =
      `<html><body><p>Write to <a href="mailto:careers@${domain}?subject=Hi">us</a>.</p><p>Agency: talent@recruit-agency.example</p><p>noreply@${domain}</p></body></html>`;
    assert.deepEqual(addressesOnPage(pages[`https://${domain}/careers`], domain), [`careers@${domain}`], 'own domain only, no no-reply');
    const found = await checkContact(leadFor(`Wren Atlas ${tag}`)!.id, { fetchText });
    assert.equal(found?.email, `careers@${domain}`);
    const w = store.getLead(leadFor(`Wren Atlas ${tag}`)!.id)!;
    assert.equal(w.contact.url, `https://${domain}/careers`);
    assert.equal(w.contact.name, 'Hiring team');

    // A site that prints nothing gives nothing: no careers@, no first.last@.
    assert.equal(await findOnSite(`saltmarsh-${tag}.example`, null, fetchText), null);
    assert.equal(await findOnSite(`saltmarsh-${tag}.example`, null, async () => '<p>Contact us through the form.</p>'), null);
  });

  await check('a lead with no public address waits, marked so, and cannot be drafted or sent', async () => {
    const id = leadFor(`Saltmarsh ${tag}`)!.id;
    await checkContact(id, { fetchText });
    const l = store.getLead(id)!;
    assert.equal(l.state, 'waiting');
    assert.equal(l.contact.email, null);
    assert.equal(l.bucket, 'new');
    await assert.rejects(writeLeadEmail(id, { ai }), /no public address/);
    assert.equal(all('SELECT 1 FROM lead_emails WHERE lead_id = ?', id).length, 0);
  });

  await check('a draft uses real facts, names them, and nothing is sent by drafting or by the background pass', async () => {
    const before = sent.length;
    const e = await writeLeadEmail(leadFor(`Wren Atlas ${tag}`)!.id, { ai });
    assert.equal(e.status, 'draft');
    assert.deepEqual(e.problems, [], `gates pass: ${e.problems.join(' | ')}`);
    assert.ok(e.words < 130);
    assert.deepEqual(e.facts.map((f) => f.factId).sort(), [F1, F2].sort());
    assert.equal(store.getLead(e.leadId)!.bucket, 'draft');
    // The background pass finds, looks up and drafts, and still sends nothing.
    const pass = await leadsPass({ fetchText, ai });
    assert.equal(pass.ran, true);
    assert.equal(sent.length, before, 'no email without the owner pressing Send');
    // And it does nothing at all while the kill switch is tripped.
    setKillState({ at: now(), reason: 'test', source: 'system' });
    assert.equal((await leadsPass({ fetchText, ai })).reason, 'stopped');
    setKillState(null);
  });

  await check('the writing rules gate: dashes, padding or an unbacked claim keep Send shut until fixed', async () => {
    const id = leadFor(`Juniper Health ${tag}`)!.id;
    const bad = goodBody(`Juniper Health ${tag}`).replace('I would be glad to show you that work.', 'I am passionate about clinics — truly — and I cut costs by 40% at every job.');
    script = () => ({ ...good(`Juniper Health ${tag}`), body: bad });
    const e = await writeLeadEmail(id, { ai });
    script = null;
    assert.ok(e.problems.some((p) => /writing rules/i.test(p)), e.problems.join(' | '));
    assert.ok(e.problems.some((p) => /40%/.test(p)), 'the truth lock catches a figure no fact backs');
    await assert.rejects(sendLeadEmail(id, e.id), (err: { code?: string }) => err.code === 'LEAD_GATES');
    const long = `${goodBody(`Juniper Health ${tag}`)}\n\n${'This line is here only to make the email far too long. '.repeat(8)}`;
    assert.ok(editLeadEmail(id, e.id, { body: long }).problems.some((p) => /under 130/.test(p)));
    const fixed = editLeadEmail(id, e.id, { body: goodBody(`Juniper Health ${tag}`).replace('I would be glad', 'I would be happy') });
    assert.deepEqual(fixed.problems, []);
    assert.ok(fixed.edited);
  });

  await check('sends go through the owner\'s mailbox only on Send, up to the day\'s cap, counted apart from applications', async () => {
    const before = sent.length;
    const juniper = leadFor(`Juniper Health ${tag}`)!.id;
    const draft = store.emailRows(juniper).find((r) => r.status === 'draft')!;
    const out = await sendLeadEmail(juniper, draft.id);
    assert.equal(out.status, 'sent');
    assert.equal(sent.length, before + 1);
    assert.equal(sent[sent.length - 1].to, `jobs@juniper-${tag}.example`);
    assert.equal(store.getLead(juniper)!.state, 'sent');
    // The owner's edit feeds the suggested-bans list like a letter's.
    assert.ok(get("SELECT 1 FROM edit_phrases WHERE application_id = ? AND phrase LIKE '%passionate%'", `lead:${draft.id}`), 'phrase removed in the edit is recorded');

    // Applications sent today do not count against the lead cap.
    const appJob = job({ company: `Elsewhere ${tag}`, source: 'greenhouse' });
    run("INSERT INTO applications (id, job_id, status, sent_at, created_at, updated_at) VALUES (?, ?, 'sent', ?, ?, ?)", uid('app'), appJob, now(), now(), now());
    const todayBefore = store.sentToday();
    assert.equal(todayBefore, 1);

    const wren = leadFor(`Wren Atlas ${tag}`)!.id;
    const w = store.emailRows(wren).find((r) => r.status === 'draft')!;
    await sendLeadEmail(wren, w.id);
    assert.equal(store.sentToday(), 2);
    // A third lead today: over the cap of 2.
    const harbor = leadFor(`Harbor Grid ${tag}`)!.id;
    run('UPDATE leads SET contact_email = ?, contact_name = ?, contact_url = ?, contact_where = ?, contact_kind = ? WHERE id = ?', `hello@harborgrid-${tag}.example`, 'Team', `https://harborgrid-${tag}.example/contact`, 'their contact page', 'site', harbor);
    const h = await writeLeadEmail(harbor, { ai });
    await assert.rejects(sendLeadEmail(harbor, h.id), (err: { code?: string }) => err.code === 'LEAD_CAP');
    assert.equal(store.getLead(harbor)!.state, 'draft', 'still waiting for tomorrow');
  });

  await check('the 90-day cooldown holds both ways: no lead after an application, no application after a lead email', async () => {
    // An application sent 40 days ago: that company is not suggested, and cannot be emailed.
    const co = `Lattice Schools ${tag}`;
    const j = job({ company: co, source: 'hackernews', email: `careers@lattice-${tag}.example` });
    const at = new Date(Date.now() - 40 * DAY).toISOString();
    run("INSERT INTO applications (id, job_id, status, sent_at, created_at, updated_at) VALUES (?, ?, 'sent', ?, ?, ?)", uid('app'), j, at, at, at);
    const r = discoverLeads({ id: camp.id, config: leadsCfg });
    assert.equal(leadFor(co), undefined);
    assert.ok(r.notAFit.some((n) => n.company === co && /Applied to/.test(n.reason) && /90-day/.test(n.reason)), JSON.stringify(r.notAFit));

    // The other way: Wren Atlas was emailed today, so an application there waits out the campaign's cooldown.
    const wrenName = `Wren Atlas ${tag}`;
    const hit = activityFor(byCompany(recentSubmissions(30, now())), { company: wrenName, companyId: null });
    assert.ok(hit.some((a) => a.lead), 'a lead email counts as contact');
    const appJob = job({ company: wrenName, source: 'greenhouse' });
    const problem = uniquenessProblem(appJob, { config: { companyCooldownDays: 30 } } as never, Date.now());
    assert.match(problem ?? '', /^Emailed Wren Atlas/);
  });

  await check('one follow-up, suggested after the set days without a reply, written as a draft the owner sends', async () => {
    const wren = leadFor(`Wren Atlas ${tag}`)!.id;
    assert.equal(store.getLead(wren)!.bucket, 'sent', 'not due yet');
    run("UPDATE lead_emails SET sent_at = ? WHERE lead_id = ? AND kind = 'first'", new Date(Date.now() - 8 * DAY).toISOString(), wren);
    assert.equal(store.getLead(wren)!.bucket, 'followup');
    script = (label) => ({ subject: 'Re: Backend help', body: `Hello Wren Atlas ${tag} team,\n\nA short note after my email to Wren Atlas ${tag} last week, in case it got buried. A reply either way helps.\n\nAyesha Khan`, facts: [], signals: [], label });
    const f = await writeLeadEmail(wren, { ai });
    script = null;
    assert.equal(f.kind, 'follow_up');
    assert.deepEqual(f.problems, []);
    const before = sent.length;
    await sendLeadEmail(wren, f.id, Date.now() + DAY); // tomorrow: room under the cap
    assert.equal(sent.length, before + 1);
    assert.ok(sent[sent.length - 1].inReplyTo, 'it threads under the first email');
    assert.equal(store.getLead(wren)!.bucket, 'sent');
    await assert.rejects(writeLeadEmail(wren, { ai }), /one follow-up/);
  });

  await check('skip keeps a reason; "Not this company" stops it for good', async () => {
    const harbor = leadFor(`Harbor Grid ${tag}`)!.id;
    skipLead(harbor, 'Too far from my field');
    const h = store.getLead(harbor)!;
    assert.equal(h.bucket, 'skipped');
    assert.equal(h.skipReason, 'Too far from my field');
    assert.equal(all("SELECT 1 FROM lead_emails WHERE lead_id = ? AND status = 'draft'", harbor).length, 0, 'its draft is dropped');

    const salt = leadFor(`Saltmarsh ${tag}`)!.id;
    notThisCompany(salt);
    assert.ok(store.isBlocked(`Saltmarsh ${tag}`));
    run('DELETE FROM leads WHERE id = ?', salt);
    const r = discoverLeads({ id: camp.id, config: leadsCfg });
    assert.equal(leadFor(`Saltmarsh ${tag}`), undefined, 'never suggested again');
    assert.ok(r.notAFit.some((n) => n.company === `Saltmarsh ${tag}` && /Not this company/.test(n.reason)));
  });

  await check('a reply from the address written to lands in Inbox and moves the lead to Replied', async () => {
    const juniper = leadFor(`Juniper Health ${tag}`)!.id;
    const firstId = store.emailRows(juniper).find((r) => r.status === 'sent')!.message_id!;
    assert.equal(matchLeadReply({ from: { address: 'someone@unrelated.example', name: '', domain: 'unrelated.example' }, inReplyTo: [], references: [] }), null);
    assert.equal(matchLeadReply({ from: { address: `cto@juniper-${tag}.example`, name: '', domain: `juniper-${tag}.example` }, inReplyTo: [], references: [] })?.leadId, juniper, 'their domain');
    const restore = setInboxDeps({ notify: async () => undefined, buildPlan: async () => ({ id: 'p', days: 1, gaps: [] }) });
    try {
      const raw = [
        `From: Juniper Hiring <jobs@juniper-${tag}.example>`,
        'To: owner@mail.example',
        `Subject: Re: Backend help at Juniper Health ${tag}`,
        `Message-ID: <reply-${tag}@juniper.example>`,
        `In-Reply-To: ${firstId}`,
        `Date: ${new Date().toUTCString()}`,
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Thanks for writing. Unfortunately we are not hiring at your level right now, but we will keep your note.',
        '',
      ].join('\r\n');
      const m = await processRaw(raw, { planWaitMs: 10 });
      assert.ok(m, 'stored in Inbox');
      assert.equal(m!.company, `Juniper Health ${tag}`);
    } finally {
      restore();
    }
    const l = store.getLead(juniper)!;
    assert.equal(l.state, 'replied');
    assert.equal(l.bucket, 'replied');
    assert.ok(l.reply.messageId);
  });

  await check('lead emails are their own lane in Results', () => {
    const v = resultsView({ campaignId: camp.id });
    const lane = v.byLane.find((r) => r.key === 'leads');
    assert.ok(lane, JSON.stringify(v.byLane));
    assert.equal(lane!.label, 'Lead emails');
    assert.equal(lane!.sent, 2, 'two companies emailed (a follow-up is not a second contact)');
    assert.equal(lane!.replied, 1);
    assert.equal(v.byGrade.some((r) => r.key === 'none'), false, 'lead emails are not graded jobs');
  });

  restoreMail();
  void calls;
}

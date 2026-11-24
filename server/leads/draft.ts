import crypto from 'node:crypto';
import { z } from 'zod/v4';
import type { SystemBlocks } from '../ai/claude.ts';
import { withCampaign } from '../ai/claude.ts';
import type { MasterProfile, ProfileFact } from '../contracts/profile.ts';
import type { LintResult, TruthResult } from '../contracts/writer.ts';
import { get, logEvent, now, run } from '../db.ts';
import { AppError } from '../errors.ts';
import { defaultWriterAi, type WriterAi } from '../writer/ai.ts';
import { loadSourceProfile, profileBlock } from '../writer/context.ts';
import { lintShort } from '../writer/lint.ts';
import { ownerRulesBlock } from '../writer/rulebook.ts';
import { rulesForPrompt } from '../writer/humanizer.ts';
import { wordCount } from '../writer/text.ts';
import { codeTruth, truthResult } from '../writer/truth.ts';
import { contactedRecently, emailRow, emailRows, isBlocked, MAX_WORDS, requireLead, signalsFor, toEmail, touch, type EmailRow, type FactUse, type LeadEmail, type LeadRow, type LeadSignal } from './store.ts';

/**
 * Lead emails: short (under 130 words), written by the writer's own seam (task `lead_draft`, inside the AI budget) from
 * the owner's profile facts and the lead's sourced signals only, then put through the same gates as a letter:
 *   - the style check for short texts (banned phrases, dashes, lists of three, a specific opening, length), with the
 *     rulebook's locked rules always on;
 *   - the truth lock (no figure, tool, employer or claim that no profile fact backs);
 *   - every fact the email uses is named with the words that carry it (underlined in the interface).
 * A draft that fails a gate is kept and shown with what fails; Send stays shut until it passes. Nothing here sends.
 */

const OutputSchema = z.object({
  subject: z.string(),
  body: z.string(),
  facts: z.array(z.object({ id: z.string(), phrase: z.string() })),
  signals: z.array(z.string()),
});
type Output = z.infer<typeof OutputSchema>;

const FIRST_RULES = `You write a short cold email from a job seeker to a company that looks like it is hiring, where none of the company's open roles is an exact match for the candidate. The candidate reads it and presses Send themselves.

Rules:
- The body is under 120 words: a greeting line "Hello <Company> team,", two or three short paragraphs, then the candidate's full name alone on the last line. No sign-off word before the name.
- The first sentence names the company and one of the signals given, in plain words.
- Say plainly why the candidate is writing instead of applying.
- Every statement about the candidate comes from the profile facts below, restated closely. Never add a number, skill, tool, employer, title or result that no fact gives. For each fact used, return its id and the exact words in the email that carry it (a phrase copied from the email).
- Mention only the signals listed for this company, as they are written. Return the ids of the signals used.
- One clear ask: a reply, or a short call if they open a role at the candidate's level.
- Plain words. No dashes. No lists of three. No "I am writing to", no "excited", no "passionate", no flattery, no markdown, no placeholders.
- Subject: under 60 characters, specific to the company, no exclamation mark.`;

const FOLLOW_RULES = `You write one short follow-up to a cold email a job seeker sent a company that has not replied. The candidate reads it and presses Send themselves.

Rules:
- The body is under 70 words: a greeting line "Hello <Company> team,", one or two short paragraphs, then the candidate's full name alone on the last line.
- The first sentence names the company.
- Add nothing about the candidate beyond the profile facts below; for each fact used return its id and the exact words in the email that carry it. Using no fact is fine here.
- No guilt, no "just checking in", no "circling back", no "bumping this", no dashes, no lists of three, no markdown.
- Subject: "Re: " and the first email's subject.`;

export function systemFor(kind: 'first' | 'follow_up', master: MasterProfile): SystemBlocks {
  return [
    { type: 'text', text: `${kind === 'first' ? FIRST_RULES : FOLLOW_RULES}\n\nPhrases and habits to avoid:\n${rulesForPrompt()}${ownerRulesBlock()}` },
    { type: 'text', text: profileBlock(master) },
  ];
}

function signalBlock(signals: LeadSignal[]): string {
  return signals.map((s) => `- [${s.id}] ${s.title}. ${s.detail} (source: ${s.source}${s.url ? `, ${s.url}` : ''}, ${s.at.slice(0, 10)})`).join('\n');
}

export function contentFor(lead: LeadRow, signals: LeadSignal[], opts: { notes?: string | null; previous?: { subject: string; body: string } | null; sent?: { subject: string; body: string } | null } = {}): string {
  const parts = [
    `# The company (third-party facts; mention, never claim as the candidate's)`,
    `Company: ${lead.company}`,
    lead.blurb ? `What they do: ${lead.blurb}` : '',
    `Writing to: ${lead.contact_name ?? 'their team'}`,
    '',
    '# Signals, each with its source',
    signalBlock(signals),
  ];
  if (opts.sent) parts.push('', '# The email that was sent and got no reply', `Subject: ${opts.sent.subject}`, opts.sent.body);
  if (opts.previous) parts.push('', '# The current draft', `Subject: ${opts.previous.subject}`, opts.previous.body);
  if (opts.notes?.trim()) parts.push('', `# The candidate's notes for this version\n${opts.notes.trim().slice(0, 600)}`);
  parts.push('', opts.sent ? 'Write the follow-up.' : opts.previous ? 'Rewrite the draft following the notes.' : 'Write the email.');
  return parts.filter((p) => p !== '').join('\n');
}

const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();
const FACT_SOURCE: Record<string, string> = { cv: 'Your CV', github: 'Your GitHub', portfolio: 'Your portfolio', manual: 'Your profile', linkedin: 'Your LinkedIn' };

/** The facts an email really uses: a real, active fact id whose phrase appears in the email as it stands. */
export function factsUsed(claimed: { id: string; phrase: string }[], body: string, facts: ProfileFact[]): FactUse[] {
  const text = norm(body);
  const out: FactUse[] = [];
  for (const c of claimed) {
    const f = facts.find((x) => x.id === c.id && x.active);
    const phrase = c.phrase.trim();
    if (!f || phrase.length < 4 || !text.includes(norm(phrase))) continue;
    if (out.some((o) => o.factId === f.id && norm(o.phrase) === norm(phrase))) continue;
    out.push({ factId: f.id, kind: f.kind, phrase, text: f.text, source: `${FACT_SOURCE[f.source] ?? 'Your profile'}${f.sourceRef && !/[\\/]/.test(f.sourceRef) ? `, ${f.sourceRef}` : ''}` });
  }
  return out;
}

export interface Gates {
  lint: LintResult;
  truth: TruthResult;
  facts: FactUse[];
  words: number;
  problems: string[];
}

/** Every gate an email must pass before it can be sent. */
export function evaluate(e: { kind: 'first' | 'follow_up'; subject: string; body: string; claimed: { id: string; phrase: string }[] }, lead: LeadRow, signals: LeadSignal[], master: MasterProfile): Gates {
  const words = wordCount(e.body);
  const lint = lintShort(e.body, { company: lead.company, specifics: signals.map((s) => s.title), minChars: 80, maxChars: 1100 });
  const truth = truthResult(
    codeTruth(
      { texts: [{ label: 'Email', text: e.body }, { label: 'Subject', text: e.subject }] },
      {
        profile: master,
        facts: master.facts,
        learning: master.learning,
        targetCompany: lead.company,
        employerText: [lead.company, lead.blurb, ...signals.map((s) => `${s.title}\n${s.detail}`)].join('\n'),
      },
    ),
  );
  const facts = factsUsed(e.claimed, e.body, master.facts);
  const problems: string[] = [];
  if (!e.subject.trim()) problems.push('No subject.');
  if (words >= MAX_WORDS) problems.push(`${words} words; it must be under ${MAX_WORDS}.`);
  for (const c of lint.checks.filter((c) => !c.pass)) problems.push(`Writing rules: ${c.id.replace(/_/g, ' ')} (${c.target}).`);
  for (const i of truth.issues.filter((i) => i.severity === 'high')) problems.push(`Not in your profile: "${i.claim}". ${i.reason}`);
  if (e.kind === 'first' && !facts.length) problems.push('It uses none of your profile facts.');
  if (/\[[^\]]{2,40}\]|\{[^}]{2,40}\}/.test(`${e.subject}\n${e.body}`)) problems.push('A placeholder is left in.');
  return { lint, truth, facts, words, problems };
}

/** Problems for a stored email, worked out again from what it says now. */
export function problemsFor(row: EmailRow, lead: LeadRow, signals: LeadSignal[], master: MasterProfile | null): string[] {
  if (!master) return ['Your profile is missing: upload your CV in Profile.'];
  const claimed = (JSON.parse(row.facts || '[]') as FactUse[]).map((f) => ({ id: f.factId, phrase: f.phrase }));
  return evaluate({ kind: row.kind, subject: row.subject, body: row.body, claimed }, lead, signals, master).problems;
}

/** A stored email with its gates read again. */
export function emailView(row: EmailRow, lead: LeadRow, signals: LeadSignal[] = signalsFor(lead.id), master: MasterProfile | null = safeMaster()): LeadEmail {
  return toEmail(row, row.status === 'draft' ? problemsFor(row, lead, signals, master) : []);
}

export function safeMaster(): MasterProfile | null {
  try {
    return loadSourceProfile();
  } catch {
    return null;
  }
}

/** The draft (first or follow-up) waiting for the owner, if any. */
export function currentDraft(leadId: string): EmailRow | undefined {
  return get<EmailRow>("SELECT * FROM lead_emails WHERE lead_id = ? AND status = 'draft' ORDER BY created_at DESC LIMIT 1", leadId);
}

/**
 * Write (or rewrite, with the owner's notes) a lead's email. `kind` is 'first' until the first email is sent, then the
 * one follow-up. Stores the draft and returns it; never sends.
 */
export async function writeLeadEmail(leadId: string, opts: { notes?: string | null; ai?: WriterAi } = {}): Promise<LeadEmail> {
  const lead = requireLead(leadId);
  if (lead.state === 'skipped') throw new AppError(409, 'SKIPPED', 'This lead was skipped.');
  if (lead.state === 'replied') throw new AppError(409, 'REPLIED', 'They replied. Answer them from Inbox.');
  if (isBlocked(lead.company)) throw new AppError(409, 'BLOCKED', `You said "Not this company" for ${lead.company}.`);
  if (!lead.contact_email) throw new AppError(409, 'NO_ADDRESS', `${lead.company} prints no public address yet, so there is no one to write to.`);
  const rows = emailRows(leadId);
  const firstSent = rows.find((r) => r.kind === 'first' && (r.status === 'sent' || r.status === 'sending'));
  const followSent = rows.find((r) => r.kind === 'follow_up' && (r.status === 'sent' || r.status === 'sending'));
  if (followSent) throw new AppError(409, 'FOLLOWED_UP', 'The one follow-up for this lead has been sent.');
  const kind: 'first' | 'follow_up' = firstSent ? 'follow_up' : 'first';
  if (kind === 'first') {
    const recent = contactedRecently({ company: lead.company, companyId: lead.company_id, leadId }, { inFlightToo: true });
    if (recent) throw new AppError(409, 'COOLDOWN', `${recent}.`);
  }
  const master = loadSourceProfile();
  const signals = signalsFor(leadId);
  const previous = rows.filter((r) => r.kind === kind && r.status === 'draft').pop() ?? null;
  const ai = opts.ai ?? defaultWriterAi;
  const system = systemFor(kind, master);
  const content = contentFor(lead, signals, { notes: opts.notes, previous: opts.notes && previous ? previous : null, sent: firstSent ?? null });

  const attempt = (label: string, extra: string): Promise<Output> =>
    withCampaign(lead.campaign_id, () => ai.ask({ task: 'lead_draft', label, system, content: extra ? `${content}\n\n${extra}` : content, schema: OutputSchema, maxTokens: 2000 }));
  const clean = (o: Output): Output => ({ ...o, subject: o.subject.replace(/[\r\n]+/g, ' ').trim().slice(0, 140), body: o.body.replace(/\r/g, '').trim() });

  let out = clean(await attempt(kind === 'first' ? 'lead_first' : 'lead_follow_up', ''));
  let gates = evaluate({ kind, subject: out.subject, body: out.body, claimed: out.facts }, lead, signals, master);
  if (gates.problems.length) {
    // One more try, told exactly what failed. The better of the two is kept, problems and all, for the owner to see.
    const again = clean(await attempt(`${kind === 'first' ? 'lead_first' : 'lead_follow_up'}_fix`, `The last version failed these checks. Fix every one:\n${gates.problems.map((p) => `- ${p}`).join('\n')}`));
    const g2 = evaluate({ kind, subject: again.subject, body: again.body, claimed: again.facts }, lead, signals, master);
    if (g2.problems.length < gates.problems.length) {
      out = again;
      gates = g2;
    }
  }
  const usedSignals = out.signals.filter((id) => signals.some((s) => s.id === id));
  const at = now();
  const id = crypto.randomUUID();
  // A rewrite replaces the waiting draft.
  if (previous) run("DELETE FROM lead_emails WHERE id = ? AND status = 'draft'", previous.id);
  run(
    `INSERT INTO lead_emails (id, lead_id, kind, status, to_addr, subject, body, original, facts, signals, lint, truth, notes, created_at, updated_at)
     VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    leadId,
    kind,
    lead.contact_email,
    out.subject,
    out.body,
    out.body,
    JSON.stringify(gates.facts),
    JSON.stringify(usedSignals),
    JSON.stringify(gates.lint),
    JSON.stringify(gates.truth),
    opts.notes?.trim() || null,
    at,
    at,
  );
  if (kind === 'first') touch(leadId, { state: 'draft' });
  logEvent('leads', `${previous ? 'Rewrote' : 'Drafted'} ${kind === 'first' ? 'an email' : 'a follow-up'} to ${lead.company}${gates.problems.length ? `; it needs a look before it can go (${gates.problems.length} check${gates.problems.length === 1 ? '' : 's'} fail)` : ''}`);
  return emailView(emailRow(id)!, requireLead(leadId), signals, master);
}

/** The owner's own edit of a draft. The gates run again on the new words; facts whose words were cut stop counting. */
export function editLeadEmail(leadId: string, emailId: string, patch: { subject?: string; body?: string }): LeadEmail {
  const lead = requireLead(leadId);
  const row = emailRow(emailId);
  if (!row || row.lead_id !== leadId) throw new AppError(404, 'NOT_FOUND', 'No such draft.');
  if (row.status !== 'draft') throw new AppError(409, 'NOT_DRAFT', 'Only a draft can be edited.');
  const subject = (patch.subject ?? row.subject).replace(/[\r\n]+/g, ' ').trim().slice(0, 140);
  const body = (patch.body ?? row.body).replace(/\r/g, '').trim();
  if (!body) throw new AppError(400, 'EMPTY', 'The email is empty.');
  const master = safeMaster();
  const signals = signalsFor(leadId);
  const claimed = (JSON.parse(row.facts || '[]') as FactUse[]).map((f) => ({ id: f.factId, phrase: f.phrase }));
  const gates = master ? evaluate({ kind: row.kind, subject, body, claimed }, lead, signals, master) : null;
  run(
    'UPDATE lead_emails SET subject = ?, body = ?, facts = ?, lint = ?, truth = ?, updated_at = ? WHERE id = ?',
    subject,
    body,
    JSON.stringify(gates?.facts ?? []),
    gates ? JSON.stringify(gates.lint) : row.lint,
    gates ? JSON.stringify(gates.truth) : row.truth,
    now(),
    emailId,
  );
  return emailView(emailRow(emailId)!, lead, signals, master);
}

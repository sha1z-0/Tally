import { logEvent, now, run } from '../db.ts';
import { AppError, redact } from '../errors.ts';
import { sendPlainEmail } from '../services/mailer.ts';
import { removedPhrases } from '../writer/learnEdits.ts';
import { letterBody } from '../writer/text.ts';
import { emailView, problemsFor, safeMaster } from './draft.ts';
import { contactedRecently, dailyCap, emailRow, emailRows, isBlocked, requireLead, sentToday, signalsFor, touch, type LeadEmail } from './store.ts';

/**
 * Sending, only ever because the owner pressed Send (POST /api/leads/:id/send). Nothing in the background calls this.
 * In order, a send must pass: the draft is the lead's and still a draft; the lead is not skipped, replied or blocked;
 * there is a public address; every gate passes (writing rules, truth lock, under 130 words); the day's lead-email cap
 * has room (counted apart from applications); for a first email, the company was not contacted in the last 90 days;
 * a follow-up is the only one and follows a sent first email. It goes out through the owner's own mailbox (SMTP).
 *
 * The row becomes `sending` (with its time, so it counts against the cap) before the SMTP call and `sent` after, so a
 * crash in between can never send twice; a failed call puts it back to `draft` with the error.
 */

export async function sendLeadEmail(leadId: string, emailId: string, nowMs = Date.now()): Promise<LeadEmail> {
  const lead = requireLead(leadId);
  const row = emailRow(emailId);
  if (!row || row.lead_id !== leadId) throw new AppError(404, 'NOT_FOUND', 'No such draft.');
  if (row.status !== 'draft') throw new AppError(409, 'NOT_DRAFT', row.status === 'sent' ? 'This email has already been sent.' : 'This email is not a draft.');
  if (lead.state === 'skipped') throw new AppError(409, 'SKIPPED', 'This lead was skipped.');
  if (lead.state === 'replied') throw new AppError(409, 'REPLIED', 'They replied. Answer them from Inbox.');
  if (isBlocked(lead.company)) throw new AppError(409, 'BLOCKED', `You said "Not this company" for ${lead.company}.`);
  if (!lead.contact_email) throw new AppError(409, 'NO_ADDRESS', `${lead.company} prints no public address, so there is no one to send to.`);

  const rows = emailRows(leadId);
  const first = rows.find((r) => r.kind === 'first' && (r.status === 'sent' || r.status === 'sending'));
  if (row.kind === 'follow_up') {
    if (!first) throw new AppError(409, 'NO_FIRST', 'A follow-up goes only after the first email.');
    if (rows.some((r) => r.kind === 'follow_up' && (r.status === 'sent' || r.status === 'sending'))) throw new AppError(409, 'FOLLOWED_UP', 'The one follow-up for this lead has been sent.');
  } else if (first) {
    throw new AppError(409, 'ALREADY_SENT', `An email to ${lead.company} has already gone.`);
  }

  const master = safeMaster();
  const problems = problemsFor(row, lead, signalsFor(leadId), master);
  if (problems.length) throw new AppError(422, 'LEAD_GATES', `Not sent. Fix these first: ${problems.join(' ')}`);

  const cap = dailyCap(lead.campaign_id);
  if (sentToday(nowMs) >= cap) throw new AppError(429, 'LEAD_CAP', `${cap} lead email${cap === 1 ? '' : 's'} a day is the limit, and today's are sent. It can go tomorrow.`);
  if (row.kind === 'first') {
    const recent = contactedRecently({ company: lead.company, companyId: lead.company_id, leadId }, { nowIso: new Date(nowMs).toISOString() });
    if (recent) throw new AppError(409, 'COOLDOWN', `Not sent. ${recent}.`);
  }

  const at = new Date(nowMs).toISOString();
  const to = lead.contact_email;
  run("UPDATE lead_emails SET status = 'sending', to_addr = ?, sent_at = ?, error = NULL, updated_at = ? WHERE id = ? AND status = 'draft'", to, at, now(), emailId);
  let messageId: string;
  try {
    messageId = await sendPlainEmail({
      to,
      subject: row.subject,
      text: row.body,
      inReplyTo: row.kind === 'follow_up' ? (first?.message_id ?? null) : null,
      references: row.kind === 'follow_up' && first?.message_id ? [first.message_id] : undefined,
    });
  } catch (err) {
    const msg = redact((err as Error).message).slice(0, 300);
    run("UPDATE lead_emails SET status = 'draft', sent_at = NULL, error = ?, updated_at = ? WHERE id = ?", msg, now(), emailId);
    throw err;
  }
  run("UPDATE lead_emails SET status = 'sent', message_id = ?, updated_at = ? WHERE id = ?", messageId, now(), emailId);
  touch(leadId, { state: 'sent' });
  learnFromLeadEdit(emailId, lead.company);
  logEvent('leads', `Sent ${row.kind === 'first' ? 'an email' : 'a follow-up'} to ${lead.company}, from your mailbox`);
  return emailView(emailRow(emailId)!, requireLead(leadId));
}

/** Phrases the owner cut from a draft feed the same "suggested banned phrases" list as letters (learnEdits.ts). */
export function learnFromLeadEdit(emailId: string, company: string): string[] {
  try {
    const row = emailRow(emailId);
    if (!row || !row.original.trim() || row.original.trim() === row.body.trim()) return [];
    const phrases = removedPhrases(letterBody(row.original), letterBody(row.body), [company]);
    const at = now();
    for (const p of phrases) run('INSERT OR IGNORE INTO edit_phrases (phrase, application_id, at) VALUES (?, ?, ?)', p, `lead:${emailId}`, at);
    return phrases;
  } catch {
    return []; // learning is a bonus: it never stops an email
  }
}

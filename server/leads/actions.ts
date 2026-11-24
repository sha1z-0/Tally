import { all, get, logEvent, run } from '../db.ts';
import { AppError } from '../errors.ts';
import { baseDomain, isFreeMail } from '../inbox/domains.ts';
import type { ParsedEmail } from '../inbox/parse.ts';
import { blockCompany, requireLead, touch } from './store.ts';

/** The owner's other decisions on a lead, and replies arriving from it. */

/** Skip, with an optional reason. Drafts waiting are dropped; anything already sent stays on record. */
export function skipLead(id: string, reason: string | null): void {
  const lead = requireLead(id);
  if (lead.state === 'replied') throw new AppError(409, 'REPLIED', 'They replied; there is nothing to skip.');
  run("DELETE FROM lead_emails WHERE lead_id = ? AND status = 'draft'", id);
  touch(id, { state: 'skipped', skip_reason: reason?.trim().slice(0, 200) || null });
  logEvent('leads', `Skipped the lead for ${lead.company}${reason?.trim() ? `: ${reason.trim().slice(0, 120)}` : ''}`);
}

/** "Not this company": skipped now, and never suggested again. */
export function notThisCompany(id: string): void {
  const lead = requireLead(id);
  blockCompany(lead.company);
  run("DELETE FROM lead_emails WHERE lead_id = ? AND status = 'draft'", id);
  if (lead.state !== 'replied') touch(id, { state: 'skipped', skip_reason: 'Not this company' });
  logEvent('leads', `${lead.company} will not be suggested as a lead again`);
}

/**
 * Is this incoming mail a reply to a lead email? The same thread (it answers a message we sent), the very address we
 * wrote to, or the company's own domain (never a free-mail domain). Only leads with an email out are considered.
 */
export function matchLeadReply(email: Pick<ParsedEmail, 'from' | 'inReplyTo' | 'references'>): { leadId: string; company: string; how: string } | null {
  const refs = [...new Set([...(email.inReplyTo ?? []), ...(email.references ?? [])])];
  if (refs.length) {
    const ph = refs.map(() => '?').join(',');
    const hit = get<{ lead_id: string; company: string }>(
      `SELECT e.lead_id, l.company FROM lead_emails e JOIN leads l ON l.id = e.lead_id WHERE e.message_id IN (${ph}) AND e.status = 'sent' LIMIT 1`,
      ...refs,
    );
    if (hit) return { leadId: hit.lead_id, company: hit.company, how: 'same thread' };
  }
  const from = email.from.address.toLowerCase();
  const sent = all<{ id: string; company: string; contact_email: string | null; domain: string | null }>(
    "SELECT l.id, l.company, l.contact_email, l.domain FROM leads l WHERE EXISTS (SELECT 1 FROM lead_emails e WHERE e.lead_id = l.id AND e.status = 'sent') ORDER BY l.updated_at DESC",
  );
  const exact = sent.find((l) => l.contact_email?.toLowerCase() === from);
  if (exact) return { leadId: exact.id, company: exact.company, how: 'from the address you wrote to' };
  const domain = email.from.domain?.toLowerCase();
  if (domain && !isFreeMail(domain)) {
    const base = baseDomain(domain);
    const same = sent.find((l) => (l.domain && baseDomain(l.domain) === base) || (l.contact_email && !isFreeMail(l.contact_email.split('@')[1] ?? '') && baseDomain(l.contact_email.split('@')[1] ?? '') === base));
    if (same) return { leadId: same.id, company: same.company, how: 'from their domain' };
  }
  return null;
}

/** A reply landed: the lead moves to Replied. */
export function recordLeadReply(leadId: string, reply: { messageId: string; class: string; at: string }): void {
  const lead = requireLead(leadId);
  run("DELETE FROM lead_emails WHERE lead_id = ? AND status = 'draft' AND kind = 'follow_up'", leadId);
  touch(leadId, { state: 'replied', reply_message_id: reply.messageId, reply_class: reply.class, replied_at: reply.at });
  if (lead.state !== 'replied') logEvent('leads', `${lead.company} replied to your lead email`);
}

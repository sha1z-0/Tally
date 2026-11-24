import type { FastifyInstance } from 'fastify';
import { z } from 'zod/v4';
import { all } from '../db.ts';
import { AppError } from '../errors.ts';
import { smtpSettings } from '../services/mailer.ts';
import { getSecret } from '../security/vault.ts';
import { AI_LIMIT, body } from '../routes/util.ts';
import { notThisCompany, skipLead } from './actions.ts';
import { checkContact } from './contact.ts';
import { discoverLeads } from './discover.ts';
import { currentDraft, editLeadEmail, emailView, safeMaster, writeLeadEmail } from './draft.ts';
import { sendLeadEmail } from './send.ts';
import {
  COOLDOWN_DAYS,
  dailyCap,
  draftsToday,
  emailRows,
  getLead,
  LEAD_VIEWS,
  leadCampaigns,
  leadRow,
  listLeads,
  MAX_WORDS,
  notAFit,
  requireLead,
  sentToday,
  signalsFor,
  type Lead,
} from './store.ts';

/**
 * Leads, behind the app's session guard like every /api route.
 *
 *   GET  /api/leads                         list with counts per state, today's sends against the cap
 *   GET  /api/leads/review                  drafts ready and follow-ups due (Today's "Leads to review")
 *   GET  /api/leads/not-a-fit               companies the last pass left out, with reasons
 *   GET  /api/leads/:id                     one lead: signals, emails, the draft and its gates, history
 *   POST /api/leads/:id/draft               write or rewrite the draft (optional notes)
 *   PUT  /api/leads/:id/emails/:emailId     the owner's edit of a draft
 *   POST /api/leads/:id/send                send the draft from the owner's mailbox (the only way anything goes out)
 *   POST /api/leads/:id/follow-up           write the one follow-up draft
 *   POST /api/leads/:id/skip                skip, with an optional reason
 *   POST /api/leads/:id/not-this-company    skip and never suggest this company again
 *   POST /api/leads/:id/contact             look for a public address again
 *   POST /api/leads/discover                find leads now from the app's own records (no AI, no sending)
 */

function mailbox() {
  const s = smtpSettings();
  return { connected: !!(s?.host && getSecret('smtp_password')), from: s ? s.from || s.user || null : null };
}

function day() {
  return { sentToday: sentToday(), cap: dailyCap(), draftsToday: draftsToday() };
}

interface HistoryItem {
  at: string;
  text: string;
}

function history(lead: Lead): HistoryItem[] {
  const out: HistoryItem[] = [{ at: lead.foundAt, text: `Found as a lead from ${lead.signalCount} signal${lead.signalCount === 1 ? '' : 's'}.` }];
  if (lead.contact.checkedAt) out.push({ at: lead.contact.checkedAt, text: lead.contact.email ? `Found ${lead.contact.email} on ${lead.contact.where ?? 'their site'}.` : 'Looked for a public address on their own site. None printed.' });
  else if (lead.contact.email && lead.contact.kind === 'posting') out.push({ at: lead.foundAt, text: `Address ${lead.contact.email} printed ${lead.contact.where ?? 'in their posting'}.` });
  for (const e of emailRows(lead.id)) {
    const what = e.kind === 'first' ? 'email' : 'follow-up';
    out.push({ at: e.created_at, text: `Drafted the ${what}${e.notes ? `, rewritten with your notes ("${e.notes.slice(0, 80)}")` : ''}.` });
    if (e.original.trim() && e.original.trim() !== e.body.trim()) out.push({ at: e.updated_at, text: `You edited the ${what}.` });
    if (e.sent_at && (e.status === 'sent' || e.status === 'sending')) out.push({ at: e.sent_at, text: `Sent the ${what} to ${e.to_addr} from your mailbox.` });
    if (e.error && e.status === 'draft') out.push({ at: e.updated_at, text: `Sending failed: ${e.error}` });
  }
  if (lead.reply.at) out.push({ at: lead.reply.at, text: 'They replied. It is in Inbox.' });
  if (lead.state === 'skipped') out.push({ at: lead.updatedAt, text: lead.skipReason === 'Not this company' ? 'You said "Not this company". It will not be suggested again.' : `Skipped by you${lead.skipReason ? `: ${lead.skipReason}` : ''}.` });
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

const ListQuery = z.object({
  view: z.enum(LEAD_VIEWS).optional(),
  q: z.string().max(120).optional(),
  campaignId: z.string().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

const Id = z.object({ id: z.string().min(1).max(80) });

export async function leadsRoutes(app: FastifyInstance) {
  app.get('/api/leads', async (req) => {
    const q = body(ListQuery, req.query);
    const list = listLeads({ view: q.view, q: q.q, campaignId: q.campaignId, limit: q.limit });
    return {
      ...list,
      ...day(),
      notAFit: notAFit().length,
      enabled: leadCampaigns().length > 0,
      rules: { maxWords: MAX_WORDS, cooldownDays: COOLDOWN_DAYS },
      mailbox: mailbox(),
    };
  });

  app.get('/api/leads/review', async () => {
    const all = listLeads({ limit: 500 }).rows;
    return { drafts: all.filter((l) => l.bucket === 'draft'), followUps: all.filter((l) => l.bucket === 'followup'), ...day() };
  });

  app.get('/api/leads/not-a-fit', async () => ({ companies: notAFit() }));

  app.post('/api/leads/discover', async () => {
    let added = 0;
    for (const c of leadCampaigns()) {
      const row = all<{ config: string }>('SELECT config FROM campaigns WHERE id = ?', c.id)[0];
      const cfg = JSON.parse(row.config) as { categories: string[]; minScore: number };
      added += discoverLeads({ id: c.id, config: { categories: cfg.categories ?? [], minScore: cfg.minScore ?? 0, leads: c.leads } }).added;
    }
    return { added };
  });

  app.get('/api/leads/:id', async (req) => {
    const { id } = body(Id, req.params);
    const lead = getLead(id);
    if (!lead) throw new AppError(404, 'NOT_FOUND', 'No such lead.');
    const row = leadRow(id)!;
    const signals = signalsFor(id);
    const master = safeMaster();
    const emails = emailRows(id).map((e) => emailView(e, row, signals, master));
    const draft = currentDraft(id);
    return {
      lead,
      signals,
      emails,
      draft: draft ? emails.find((e) => e.id === draft.id) ?? null : null,
      history: history(lead),
      mailbox: mailbox(),
      ...day(),
      rules: { maxWords: MAX_WORDS, cooldownDays: COOLDOWN_DAYS },
    };
  });

  app.post('/api/leads/:id/draft', AI_LIMIT, async (req) => {
    const { id } = body(Id, req.params);
    const { notes } = body(z.object({ notes: z.string().max(600).optional() }), req.body);
    return writeLeadEmail(id, { notes: notes ?? null });
  });

  app.post('/api/leads/:id/follow-up', AI_LIMIT, async (req) => {
    const { id } = body(Id, req.params);
    const lead = getLead(id);
    if (!lead) throw new AppError(404, 'NOT_FOUND', 'No such lead.');
    if (lead.bucket !== 'followup') throw new AppError(409, 'NOT_DUE', lead.followUp.sentAt ? 'The one follow-up has been sent.' : 'A follow-up is suggested only after the first email has had time for a reply.');
    return writeLeadEmail(id);
  });

  app.put('/api/leads/:id/emails/:emailId', async (req) => {
    const p = body(z.object({ id: z.string().min(1).max(80), emailId: z.string().min(1).max(80) }), req.params);
    const patch = body(z.object({ subject: z.string().max(200).optional(), body: z.string().max(6000).optional() }), req.body);
    return editLeadEmail(p.id, p.emailId, patch);
  });

  app.post('/api/leads/:id/send', async (req) => {
    const { id } = body(Id, req.params);
    const { emailId } = body(z.object({ emailId: z.string().min(1).max(80) }), req.body);
    return sendLeadEmail(id, emailId);
  });

  app.post('/api/leads/:id/skip', async (req) => {
    const { id } = body(Id, req.params);
    const { reason } = body(z.object({ reason: z.string().max(200).optional() }), req.body);
    skipLead(id, reason ?? null);
    return getLead(id);
  });

  app.post('/api/leads/:id/not-this-company', async (req) => {
    const { id } = body(Id, req.params);
    notThisCompany(id);
    return getLead(id);
  });

  app.post('/api/leads/:id/contact', async (req) => {
    const { id } = body(Id, req.params);
    requireLead(id);
    const found = await checkContact(id);
    return { found: !!found, lead: getLead(id) };
  });
}

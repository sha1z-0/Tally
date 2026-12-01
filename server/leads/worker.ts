import { envVar } from '../env.ts';
import { apiKey, REPLAY } from '../ai/claude.ts';
import { killState, stopFilePresent } from '../campaign/kill.ts';
import { inWindow } from '../campaign/time.ts';
import type { CampaignConfig } from '../contracts/campaign.ts';
import { all, logEvent } from '../db.ts';
import { redact } from '../errors.ts';
import type { WriterAi } from '../writer/ai.ts';
import { checkContact, type FetchText } from './contact.ts';
import { discoverLeads } from './discover.ts';
import { writeLeadEmail } from './draft.ts';
import { draftsToday, draftsWaiting, leadRow, toLead } from './store.ts';

/**
 * The background pass, for running campaigns with leads switched on, inside their active hours, and never while the
 * kill switch is tripped or the STOP file is present. It finds leads (reading the app's own records), looks for public
 * addresses (a few polite page reads), and writes drafts. Drafts cost AI money, so at most the day's email cap of them
 * is written per day, and none while that many already wait unread. It never sends: only the owner's Send does.
 */

const CONTACTS_PER_PASS = 4;
const DRAFTS_PER_PASS = 3;
/** A lead with no public address is looked at again after this long. */
const RECHECK_MS = 7 * 86_400_000;

export interface LeadsPass {
  ran: boolean;
  reason?: string;
  discovered: number;
  contacts: number;
  drafted: number;
}

interface CampaignRow {
  id: string;
  name: string;
  config: string;
}

export async function leadsPass(opts: { nowMs?: number; fetchText?: FetchText; ai?: WriterAi } = {}): Promise<LeadsPass> {
  const nowMs = opts.nowMs ?? Date.now();
  const out: LeadsPass = { ran: false, discovered: 0, contacts: 0, drafted: 0 };
  if (killState() || stopFilePresent()) return { ...out, reason: 'stopped' };
  const running = all<CampaignRow>("SELECT id, name, config FROM campaigns WHERE status = 'active'")
    .map((r) => ({ id: r.id, name: r.name, config: JSON.parse(r.config) as CampaignConfig }))
    .filter((c) => c.config.leads?.enabled);
  if (!running.length) return { ...out, reason: 'no running campaign has leads on' };
  const open = running.filter((c) => inWindow(nowMs, c.config.activeHours));
  if (!open.length) return { ...out, reason: 'outside active hours' };
  out.ran = true;

  for (const c of open) {
    try {
      out.discovered += discoverLeads({ id: c.id, config: { categories: c.config.categories, minScore: c.config.minScore, leads: c.config.leads } }, nowMs).added;
    } catch (err) {
      logEvent('leads', `Finding leads failed: ${redact((err as Error).message).slice(0, 160)}`);
    }
  }

  // Addresses: new leads first, then ones that waited a week.
  const recheckBefore = new Date(nowMs - RECHECK_MS).toISOString();
  const toCheck = all<{ id: string }>(
    `SELECT id FROM leads WHERE contact_email IS NULL AND domain IS NOT NULL
        AND ((state = 'new' AND contact_checked_at IS NULL) OR (state = 'waiting' AND contact_checked_at < ?))
      ORDER BY found_at DESC LIMIT ?`,
    recheckBefore,
    CONTACTS_PER_PASS,
  );
  for (const l of toCheck) {
    if (killState()) break;
    if (await checkContact(l.id, { fetchText: opts.fetchText })) out.contacts++;
  }
  // A lead with no domain at all has nowhere to look: it waits.
  for (const l of all<{ id: string }>("SELECT id FROM leads WHERE state = 'new' AND contact_email IS NULL AND domain IS NULL")) await checkContact(l.id);

  // Drafts: only with a way to write them, within the day's cap.
  const canWrite = !!opts.ai || (!REPLAY && !!apiKey());
  if (!canWrite) return out;
  const cap = Math.max(...open.map((c) => c.config.leads.perDay));
  let room = Math.min(DRAFTS_PER_PASS, cap - draftsToday(nowMs), cap - draftsWaiting());
  if (room <= 0) return out;
  const campaignIds = new Set(open.map((c) => c.id));
  // Follow-ups due first (they finish something already started), then new leads, oldest first.
  const followUps = all<{ id: string }>("SELECT id FROM leads WHERE state = 'sent' ORDER BY updated_at ASC LIMIT 50")
    .map((r) => toLead(leadRow(r.id)!, nowMs))
    .filter((l) => l.bucket === 'followup' && !l.followUp.drafted && (!l.campaignId || campaignIds.has(l.campaignId)));
  const fresh = all<{ id: string; campaign_id: string | null }>("SELECT id, campaign_id FROM leads WHERE state = 'new' AND contact_email IS NOT NULL ORDER BY found_at ASC LIMIT 20").filter(
    (r) => !r.campaign_id || campaignIds.has(r.campaign_id),
  );
  for (const id of [...followUps.map((l) => l.id), ...fresh.map((r) => r.id)]) {
    if (room <= 0 || killState()) break;
    try {
      await writeLeadEmail(id, { ai: opts.ai });
      out.drafted++;
      room--;
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'BUDGET' || code === 'NO_API_KEY' || code === 'AI_AUTH') break;
      logEvent('leads', `Could not draft for a lead: ${redact((err as Error).message).slice(0, 160)}`);
    }
  }
  return out;
}

let timer: NodeJS.Timeout | null = null;
let busy = false;

/** Every 15 minutes. Off in replay mode (tests and the demo) and with TALLY_LEADS_OFF=1. */
export function startLeadsWorker(): void {
  if (timer || REPLAY || envVar('LEADS_OFF') === '1') return;
  const run = async () => {
    if (busy) return;
    busy = true;
    try {
      await leadsPass();
    } catch (err) {
      logEvent('leads', `Lead pass failed: ${redact((err as Error).message).slice(0, 160)}`);
    } finally {
      busy = false;
    }
  };
  timer = setInterval(() => void run(), 15 * 60_000);
  timer.unref();
  setTimeout(() => void run(), 60_000).unref();
}

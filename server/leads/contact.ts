import { get, logEvent, now } from '../db.ts';
import { redact } from '../errors.ts';
import { baseDomain, hostOf, isFreeMail } from '../inbox/domains.ts';
import { getText } from '../sources/http.ts';
import { requireLead, touch } from './store.ts';

/**
 * Finding who to write to. Only an address the company printed itself counts:
 *   1. an address in one of their postings (found at discovery: jobs.apply_email, the "Who is hiring" post);
 *   2. a mailto: link, or an address on their own domain written out, on their own careers, jobs, contact or about page.
 * Pages are fetched politely (robots.txt first, a gap between requests, the shared SSRF guard). An address is never built
 * from a pattern (first.last@, careers@ the domain), and never taken from a third-party site. No public address: the
 * lead waits, marked "no public address".
 */

export type FetchText = (url: string) => Promise<string>;

const politeGet: FetchText = (url) => getText(url, { robots: true, accept: 'text/html', timeoutMs: 15_000, maxBytes: 2 * 1024 * 1024 });

/** Addresses that never reach anyone hiring. */
const NOT_FOR_US = /^(no-?reply|do-?not-?reply|donotreply|privacy|legal|abuse|security|press|media|pr|billing|invoices?|accounts?|sales|support|help|helpdesk|unsubscribe|gdpr|dpo|dmca|webmaster|postmaster|hostmaster|admin|root|marketing|partners?|investors?|ir)$/i;
const HIRING = /^(careers?|jobs?|hiring|talent|recruit(ing|ment|ers?)?|work|join|joinus|people|hr|apply|applications?)$/i;
const FOUNDERS = /^(founders?|ceo|cofounders?)$/i;
const ENGINEERING = /^(engineering|eng|tech|cto|dev|developers?)$/i;
const GENERAL = /^(hello|hi|hey|team|contact|info|office|general|mail)$/i;

/** Who an address reaches, in words, from its local part. */
export function contactName(email: string): string {
  const local = email.split('@')[0] ?? '';
  if (HIRING.test(local)) return 'Hiring team';
  if (FOUNDERS.test(local)) return 'Founders';
  if (ENGINEERING.test(local)) return 'Engineering team';
  if (GENERAL.test(local)) return 'Team';
  return 'Hiring contact';
}

const rank = (email: string) => {
  const local = email.split('@')[0] ?? '';
  return HIRING.test(local) ? 0 : FOUNDERS.test(local) ? 1 : ENGINEERING.test(local) ? 2 : GENERAL.test(local) ? 3 : 4;
};

const EMAIL_IN_TEXT = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const VALID = /^[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[a-z]{2,}$/i;

/** Every address on a page that belongs to the company's own domain: mailto: links first, then written-out ones. */
export function addressesOnPage(html: string, domain: string): string[] {
  const base = baseDomain(domain);
  const out: string[] = [];
  const add = (raw: string) => {
    let e = raw;
    try {
      e = decodeURIComponent(raw);
    } catch {
      /* keep it as written */
    }
    e = e.replace(/^mailto:/i, '').split('?')[0].trim().toLowerCase().replace(/[.,;:]+$/, '');
    if (!VALID.test(e)) return;
    const d = e.split('@')[1];
    if (!d || baseDomain(d) !== base || isFreeMail(d)) return;
    if (NOT_FOR_US.test(e.split('@')[0])) return;
    if (!out.includes(e)) out.push(e);
  };
  for (const m of html.matchAll(/href\s*=\s*["']\s*mailto:([^"'>\s]+)/gi)) add(m[1]);
  const text = html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&#64;|&commat;/gi, '@');
  for (const m of text.matchAll(EMAIL_IN_TEXT)) add(m[0]);
  return out;
}

/** The pages worth reading, in order: their careers page if it is on their own domain, then the usual paths. */
export function pagesFor(domain: string, careersUrl: string | null): { url: string; where: string }[] {
  const out: { url: string; where: string }[] = [];
  const host = hostOf(careersUrl);
  if (careersUrl && host && baseDomain(host) === baseDomain(domain) && /^https:\/\//i.test(careersUrl)) out.push({ url: careersUrl, where: 'their careers page' });
  for (const [path, where] of [
    ['/careers', 'their careers page'],
    ['/jobs', 'their jobs page'],
    ['/contact', 'their contact page'],
    ['/about', 'their about page'],
  ] as const) {
    const url = `https://${baseDomain(domain)}${path}`;
    if (!out.some((p) => p.url.replace(/\/$/, '') === url)) out.push({ url, where });
  }
  return out.slice(0, 4);
}

export interface FoundContact {
  email: string;
  name: string;
  url: string;
  where: string;
  kind: 'site' | 'posting';
}

/** Look on the company's own pages. Null when none of them prints an address. */
export async function findOnSite(domain: string, careersUrl: string | null, fetchText: FetchText = politeGet): Promise<FoundContact | null> {
  let best: FoundContact | null = null;
  for (const page of pagesFor(domain, careersUrl)) {
    let html: string;
    try {
      html = await fetchText(page.url);
    } catch {
      continue; // robots.txt said no, the page is missing, or the site is down: never a reason to guess
    }
    const found = addressesOnPage(html, domain).sort((a, b) => rank(a) - rank(b));
    if (found.length && (!best || rank(found[0]) < rank(best.email))) best = { email: found[0], name: contactName(found[0]), url: page.url, where: page.where, kind: 'site' };
    if (best && rank(best.email) === 0) break;
  }
  return best;
}

/**
 * Find (or re-check) a lead's address. A lead that already has one from its posting keeps it. With none found it waits,
 * marked "no public address"; it is checked again on a later pass.
 */
export async function checkContact(leadId: string, opts: { fetchText?: FetchText; careersUrl?: string | null } = {}): Promise<FoundContact | null> {
  const lead = requireLead(leadId);
  if (lead.contact_email) return { email: lead.contact_email, name: lead.contact_name ?? contactName(lead.contact_email), url: lead.contact_url ?? '', where: lead.contact_where ?? '', kind: lead.contact_kind === 'site' ? 'site' : 'posting' };
  let found: FoundContact | null = null;
  if (lead.domain) {
    const careersUrl = opts.careersUrl !== undefined ? opts.careersUrl : lead.company_id ? (get<{ careers_url: string | null }>('SELECT careers_url FROM companies WHERE id = ?', lead.company_id)?.careers_url ?? null) : null;
    try {
      found = await findOnSite(lead.domain, careersUrl, opts.fetchText);
    } catch (err) {
      logEvent('leads', `Could not read ${lead.company}'s site: ${redact((err as Error).message).slice(0, 120)}`);
    }
  }
  const at = now();
  if (found) {
    touch(leadId, { contact_email: found.email, contact_name: found.name, contact_url: found.url, contact_where: found.where, contact_kind: 'site', contact_checked_at: at, state: lead.state === 'waiting' ? 'new' : lead.state });
  } else {
    touch(leadId, { contact_checked_at: at, state: lead.state === 'new' ? 'waiting' : lead.state });
  }
  return found;
}

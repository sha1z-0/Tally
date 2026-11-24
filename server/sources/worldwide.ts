import { XMLParser } from 'fast-xml-parser';
import { cleanHtml } from '../security/sanitize.ts';
import { getJson, getText, HttpError } from './http.ts';
import type { Connector, RawJob, SourceContext } from './types.ts';
import { htmlToText, isRemote, toIso, withinDays } from './util.ts';

/**
 * Sources of remote roles open outside the US (verified live on 2026-11-24, see
 * docs/SOURCES.md §22): Jobgether's public job-search API (filters by where the
 * candidate may live and by seniority), Workable's cross-company job board
 * (remote roles by the country they can be done from), Real Work From Anywhere
 * (only roles open worldwide) and Workew (a WP Job Manager board with a
 * location field). Each posting keeps the location text its source gives, so
 * the region-lock filter in server/match/filters.ts can judge it.
 */

// ── Shared: what to search for, and where ──────────────────────────────────

const REMOTE_WORDS = /^(remote|anywhere|worldwide|global|wfh|work from home|distributed)$/i;

/** Campaign roles to search, deduped and capped; a generic engineering query when there are none. */
export function searchRoles(ctx: Pick<SourceContext, 'roles'>, cap = 3): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of ctx.roles ?? []) {
    const t = r.trim().replace(/\s+/g, ' ');
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return (out.length ? out : ['software engineer']).slice(0, cap);
}

/**
 * Place names from the campaign locations ("Lisbon, Portugal" gives "Lisbon" and
 * "Portugal"), without the remote words, most general (last) part first.
 */
export function searchPlaces(ctx: Pick<SourceContext, 'locations'>, cap = 3): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const loc of ctx.locations ?? []) {
    const parts = loc.split(/[,;/|()]+/).map((p) => p.trim()).filter((p) => p && !REMOTE_WORDS.test(p));
    for (const p of parts.reverse()) {
      if (seen.has(p.toLowerCase())) continue;
      seen.add(p.toLowerCase());
      out.push(p);
    }
  }
  return out.slice(0, cap);
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

// ── Jobgether (public job-search API) ──────────────────────────────────────

export interface JobgetherJob {
  id: string;
  title: string;
  company: string;
  url: string;
  location?: string;
  remote?: string;
  contractType?: string;
  experience?: string;
  salaryRange?: string;
  jobFunctions?: string[];
  postedAt?: string;
}

interface JobgetherPage {
  jobs?: JobgetherJob[];
  pagination?: { page?: number; limit?: number; hasMore?: boolean };
}

export function jobgetherToRaw(j: JobgetherJob): RawJob {
  // "60000-80000 EUR": annual figures (the API's salary filters are annual).
  const pay = (j.salaryRange ?? '').match(/^\s*(\d+)\s*-\s*(\d+)\s*([A-Z]{3})\s*$/);
  const lo = pay ? Number(pay[1]) : null;
  const hi = pay ? Number(pay[2]) : null;
  const facts = [j.remote, j.contractType, j.experience].filter(Boolean).join(' · ');
  return {
    source: 'jobgether',
    externalId: j.id,
    title: j.title,
    company: j.company || 'Unknown',
    location: j.location ?? '',
    // "Full Remote" / "Remote first" are remote; "Hybrid" is not.
    remote: isRemote(j.remote),
    url: j.url,
    // The API returns no description: describe the posting with the fields it does return.
    descriptionText: [
      `${j.title} at ${j.company}.`,
      facts,
      j.location ? `Open to candidates in: ${j.location}.` : '',
      j.jobFunctions?.length ? `Job function: ${j.jobFunctions.join(', ')}.` : '',
    ]
      .filter(Boolean)
      .join('\n'),
    descriptionHtml: '',
    postedAt: toIso(j.postedAt),
    salaryMin: lo && lo > 0 ? lo : null,
    salaryMax: hi && hi > 0 ? hi : null,
    salaryCurrency: pay ? pay[3] : null,
    tags: [j.experience, j.contractType, ...(j.jobFunctions ?? [])].filter((t): t is string => !!t),
  };
}

const JOBGETHER = 'https://jobgether.com/astroapi/ai/jobs.json';

/**
 * Jobgether publishes this endpoint for automated readers (robots.txt allows
 * `/astroapi/ai/jobs.json?*`, llms.txt documents it). A location slug such as
 * "portugal" or "south-asia" returns roles open there plus those open anywhere.
 */
export const jobgether: Connector = {
  id: 'jobgether',
  label: 'Jobgether',
  kind: 'aggregator',
  homepage: 'https://jobgether.com',
  description: 'Remote roles filtered by where you can work from (your campaign locations, or "anywhere"), with seniority levels, from Jobgether’s public job-search API.',
  defaultEnabled: true,
  timeoutMs: 120_000,
  async run(ctx) {
    let places = searchPlaces(ctx).map(slug).filter(Boolean);
    if (!places.length) places = ['anywhere'];
    const roles = searchRoles(ctx);
    const seen = new Set<string>();
    const out: RawJob[] = [];
    const bad = new Set<string>();
    let ok = 0;
    let failed = 0;
    for (const place of places) {
      for (const role of roles) {
        if (bad.has(place)) break;
        for (let page = 1; page <= 2; page++) {
          const q = new URLSearchParams({ keyword: role, locations: place, sort: 'date', limit: '25', page: String(page) });
          let data: JobgetherPage;
          try {
            data = await getJson<JobgetherPage>(`${JOBGETHER}?${q}`, { minIntervalMs: 1000, timeoutMs: 30_000 });
            ok++;
          } catch (err) {
            failed++;
            // An unknown location slug is a 400: drop that place, keep the rest.
            if (err instanceof HttpError && err.status === 400) {
              bad.add(place);
              ctx.log(`Jobgether: no location called "${place}", skipping it`);
            }
            break;
          }
          const jobs = (data.jobs ?? []).filter((j) => j?.id && j.title && j.url);
          for (const j of jobs) {
            if (seen.has(j.id)) continue;
            seen.add(j.id);
            out.push(jobgetherToRaw(j));
          }
          const last = jobs[jobs.length - 1];
          if (!data.pagination?.hasMore || !jobs.length || (last && !withinDays(toIso(last.postedAt), ctx.maxAgeDays))) break;
        }
      }
    }
    // Every place unknown: fall back to roles open anywhere.
    if (!out.length && bad.size === places.length && !places.includes('anywhere')) {
      return jobgether.run({ ...ctx, locations: [] });
    }
    if (!ok && failed) throw new Error(`Jobgether: all ${failed} request(s) failed`);
    return out;
  },
};

// ── Workable job board (cross-company search) ──────────────────────────────

export interface WorkableBoardJob {
  id: string;
  title: string;
  description?: string;
  requirementsSection?: string;
  benefitsSection?: string;
  employmentType?: string;
  department?: string;
  url: string;
  locations?: string[];
  location?: { city?: string | null; subregion?: string | null; countryName?: string | null };
  created?: string;
  company?: { title?: string; website?: string };
  workplace?: string;
}

interface WorkableBoardPage {
  jobs?: WorkableBoardJob[];
  nextPageToken?: string;
  totalSize?: number;
}

function workablePlaces(j: WorkableBoardJob): string[] {
  const listed = (j.locations ?? []).filter((l) => l && !/^telecommute$/i.test(l));
  if (listed.length) return listed;
  const l = j.location;
  const one = [l?.city, l?.subregion, l?.countryName].filter(Boolean).join(', ');
  return one ? [one] : [];
}

/**
 * One RawJob per role: Workable lists a remote role once per location it can be
 * done from (same company, same title), so those rows are merged and their
 * locations joined.
 */
export function workableBoardToRaw(rows: WorkableBoardJob[]): RawJob[] {
  const byKey = new Map<string, RawJob>();
  for (const j of rows) {
    if (!j?.id || !j.title || !j.url) continue;
    const company = j.company?.title || 'Unknown';
    const key = `${company.toLowerCase()}|${j.title.toLowerCase().trim()}`;
    const places = workablePlaces(j);
    const prev = byKey.get(key);
    if (prev) {
      const merged = new Set([...prev.location.split('; ').filter(Boolean), ...places]);
      prev.location = [...merged].join('; ');
      continue;
    }
    const html = cleanHtml([j.description, j.requirementsSection, j.benefitsSection].filter(Boolean).join('\n'));
    byKey.set(key, {
      source: 'workablejobs',
      externalId: j.id,
      title: j.title,
      company,
      location: places.join('; '),
      remote: j.workplace === 'remote' || (j.locations ?? []).some((l) => /^telecommute$/i.test(l)),
      url: j.url,
      descriptionHtml: html,
      descriptionText: htmlToText(html),
      postedAt: toIso(j.created),
      tags: [j.employmentType, j.workplace ? `mode:${j.workplace.replace('_', '-')}` : '', j.department].filter((t): t is string => !!t),
    });
  }
  return [...byKey.values()];
}

const WORKABLE_BOARD = 'https://jobs.workable.com/api/v1/jobs';

/**
 * Workable's public job board search (jobs.workable.com): every company on
 * Workable, not just the registry's boards. robots.txt allows `/api/`; the
 * board's terms allow use for looking for and applying to jobs. Remote roles
 * only, searched by role and by each campaign location.
 */
export const workablejobs: Connector = {
  id: 'workablejobs',
  label: 'Workable job board',
  kind: 'aggregator',
  homepage: 'https://jobs.workable.com',
  description: 'Remote roles from every company hiring on Workable, searched by your roles and by the countries in your campaign locations.',
  defaultEnabled: true,
  timeoutMs: 120_000,
  async run(ctx) {
    const places: (string | null)[] = searchPlaces(ctx);
    if (!places.length) places.push(null);
    const days = String(Math.max(1, Math.min(30, ctx.maxAgeDays)));
    const rows: WorkableBoardJob[] = [];
    let ok = 0;
    let failed = 0;
    for (const place of places) {
      for (const role of searchRoles(ctx)) {
        let token: string | undefined;
        for (let page = 0; page < 2; page++) {
          const q = new URLSearchParams({ query: role, workplace: 'remote', day_range: days });
          if (place) q.set('location', place);
          if (token) q.set('pageToken', token);
          let data: WorkableBoardPage;
          try {
            data = await getJson<WorkableBoardPage>(`${WORKABLE_BOARD}?${q}`, { minIntervalMs: 1000, timeoutMs: 30_000 });
            ok++;
          } catch {
            failed++;
            break;
          }
          rows.push(...(data.jobs ?? []));
          token = data.nextPageToken;
          if (!token || !data.jobs?.length) break;
        }
      }
    }
    if (!ok && failed) throw new Error(`Workable job board: all ${failed} request(s) failed`);
    const seen = new Set<string>();
    return workableBoardToRaw(rows.filter((r) => r?.id && !seen.has(r.id) && seen.add(r.id)));
  },
};

// ── RSS boards ─────────────────────────────────────────────────────────────

const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', processEntities: true, cdataPropName: false });
type Item = Record<string, unknown>;
const str = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'object' ? String((v as Item)['#text'] ?? '') : String(v));
const rssItems = (doc: string): Item[] => [xml.parse(doc)?.rss?.channel?.item ?? []].flat();

/**
 * Real Work From Anywhere lists only roles that can be done from any country.
 * Its RSS (linked from /rss-feeds; robots.txt allows everything but /go/) has
 * "Role at Company" titles and the company as the author.
 */
export function parseRealWorkFromAnywhere(doc: string): RawJob[] {
  return rssItems(doc).map<RawJob>((it) => {
    const title = str(it.title).trim();
    const author = str(it.author).trim();
    const cut = title.lastIndexOf(' at ');
    const company = author || (cut > 0 ? title.slice(cut + 4) : '') || 'Unknown';
    const role = author && title.endsWith(` at ${author}`) ? title.slice(0, -(author.length + 4)) : cut > 0 ? title.slice(0, cut) : title;
    const html = cleanHtml(str(it.description));
    return {
      source: 'realworkfromanywhere',
      externalId: str(it.guid) || str(it.link),
      title: role.trim() || title,
      company,
      // The board's only listing rule is "open to candidates anywhere"; the
      // description is still read for any restriction the employer states.
      location: 'Remote',
      remote: true,
      url: str(it.link),
      descriptionHtml: html,
      descriptionText: htmlToText(html),
      postedAt: toIso(str(it.pubDate)),
      tags: ['work-from-anywhere'],
    };
  });
}

export const realworkfromanywhere: Connector = {
  id: 'realworkfromanywhere',
  label: 'Real Work From Anywhere',
  kind: 'feed',
  homepage: 'https://www.realworkfromanywhere.com',
  description: 'Only remote roles open to candidates in any country, from the board’s public RSS feed.',
  defaultEnabled: true,
  async run() {
    return parseRealWorkFromAnywhere(await getText('https://www.realworkfromanywhere.com/rss.xml', { accept: 'application/rss+xml, text/xml', maxBytes: 8 * 1024 * 1024 }));
  },
};

/** Workew: a remote-only WP Job Manager board; its job feed carries company and location fields. */
export function parseWorkew(doc: string): RawJob[] {
  return rssItems(doc).map<RawJob>((it) => {
    const location = str(it['job_listing:location']).trim();
    const html = cleanHtml(str(it['content:encoded'] ?? it.description));
    return {
      source: 'workew',
      externalId: str(it.guid) || str(it.link),
      title: str(it.title).trim(),
      company: str(it['job_listing:company']).trim() || 'Unknown',
      location: location || 'Remote',
      remote: true,
      url: str(it.link),
      descriptionHtml: html,
      descriptionText: htmlToText(html),
      postedAt: toIso(str(it.pubDate)),
      tags: [str(it['job_listing:job_type']), str(it['job_listing:job_category'])].map((t) => t.trim()).filter(Boolean),
    };
  });
}

export const workew: Connector = {
  id: 'workew',
  label: 'Workew',
  kind: 'feed',
  homepage: 'https://workew.com',
  description: 'Remote-only roles with the region each is open to (e.g. "Fully Remote", "Remote Europe"), from Workew’s job feed.',
  defaultEnabled: true,
  async run() {
    return parseWorkew(await getText('https://workew.com/?feed=job_feed&posts_per_page=50', { accept: 'application/rss+xml, text/xml' }));
  },
};

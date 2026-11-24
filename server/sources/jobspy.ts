import { jobspyRowToRaw, jobspyStatus, runJobSpy } from '../scout/jobspy.ts';
import { scoutSettings, scoutState, setScoutState } from '../scout/settings.ts';
import { loadProfile } from '../services/profileStore.ts';
import { searchTerms } from './local.ts';
import type { Connector, RawJob } from './types.ts';
import { SourceUnavailable } from './util.ts';

/**
 * Aggregators through the JobSpy sidecar: LinkedIn, Indeed, Glassdoor, Google
 * Jobs, ZipRecruiter, Bayt and Naukri guest search. Never logged in. Search
 * terms rotate through the campaign's roles × locations, a few per run, so
 * every combination is covered over a day without hammering any one site.
 */

const COUNTRY_INDEED: [RegExp, string][] = [
  [/pakistan|lahore|karachi|islamabad/i, 'Pakistan'],
  [/\b(uae|dubai|abu dhabi|emirates)\b/i, 'United Arab Emirates'],
  [/saudi|riyadh|jeddah/i, 'Saudi Arabia'],
  [/qatar|doha/i, 'Qatar'],
  [/\b(uk|united kingdom|london|england)\b/i, 'UK'],
  [/germany|berlin|munich/i, 'Germany'],
  [/canada|toronto|vancouver/i, 'Canada'],
  [/india|bangalore|bengaluru|hyderabad|pune/i, 'India'],
  [/netherlands|amsterdam/i, 'Netherlands'],
  [/ireland|dublin/i, 'Ireland'],
  [/australia|sydney|melbourne/i, 'Australia'],
];

/** The Indeed country for a place name, or null when it isn't one we know. */
export function indeedCountry(place: string | null | undefined): string | null {
  return place ? (COUNTRY_INDEED.find(([re]) => re.test(place))?.[1] ?? null) : null;
}

/**
 * Search combinations: each role × each place. A plain "Remote" search on Indeed and LinkedIn
 * mostly returns jobs open only to the US, so when the owner's home country is known a second
 * remote search is added from there ("Remote, Ireland"): remote roles those sites list for it.
 */
export function jobspyCombos(roles: string[], locations: string[], home?: string | null): { term: string; location: string }[] {
  const locs = locations.length ? locations : ['Remote'];
  const remote = locs.some((l) => /remote|anywhere/i.test(l));
  const homeAlready = !!home && locs.some((l) => indeedCountry(l) === home);
  const all = remote && home && !homeAlready ? [...locs, `Remote, ${home}`] : locs;
  return roles.flatMap((term) => all.map((location) => ({ term, location })));
}

export const jobspy: Connector = {
  id: 'jobspy',
  label: 'LinkedIn · Indeed · Google · Bayt (JobSpy)',
  kind: 'aggregator',
  homepage: 'https://github.com/speedyapply/JobSpy',
  description: 'Public guest search on LinkedIn, Indeed, Glassdoor, Google Jobs, ZipRecruiter, Bayt and Naukri through the local JobSpy sidecar (needs Python; never logs in).',
  defaultEnabled: true,
  timeoutMs: 30 * 60_000,
  async availability() {
    const s = await jobspyStatus();
    return s.available ? null : s.reason;
  },
  async run(ctx) {
    const status = await jobspyStatus();
    if (!status.available) throw new SourceUnavailable(status.reason ?? 'JobSpy sidecar unavailable');
    const cfg = scoutSettings().jobspy;
    const combos = jobspyCombos(searchTerms(ctx, 12), ctx.locations ?? [], indeedCountry(loadProfile()?.location));
    const cursor = scoutState<number>('jobspy.cursor', 0) % Math.max(1, combos.length);
    const picked = Array.from({ length: Math.min(cfg.termsPerRun, combos.length) }, (_, i) => combos[(cursor + i) % combos.length]);
    setScoutState('jobspy.cursor', (cursor + picked.length) % Math.max(1, combos.length));

    const out: RawJob[] = [];
    let failures = 0;
    for (const c of picked) {
      const remote = /remote|anywhere/i.test(c.location);
      const country = indeedCountry(c.location);
      const res = await runJobSpy(
        {
          sites: cfg.sites,
          search_term: c.term,
          // "Remote, Ireland": remote roles listed for that country; plain "Remote": no place at all.
          location: remote ? (country ?? undefined) : c.location,
          is_remote: remote || ctx.remoteOnly,
          results_wanted: cfg.resultsPerSite,
          hours_old: cfg.hoursOld,
          country_indeed: country ?? cfg.countryIndeed,
          proxies: cfg.proxies,
          pause_seconds: 3,
        },
        cfg.timeoutSec * 1000,
      );
      if (res.unavailable) throw new SourceUnavailable(res.error ?? 'JobSpy is not installed');
      if (!res.ok) failures++;
      for (const e of res.errors) ctx.log(`JobSpy ${e.site} ("${c.term}", ${c.location}): ${e.error.slice(0, 160)}`);
      const rows = res.jobs.map(jobspyRowToRaw).filter((j): j is RawJob => !!j);
      ctx.log(`JobSpy "${c.term}" · ${c.location}: ${rows.length} postings ${res.counts ? JSON.stringify(res.counts) : ''}`);
      out.push(...rows);
    }
    if (picked.length && failures === picked.length) throw new Error('JobSpy: every search failed');
    ctx.discover?.(out.map((j) => j.applyUrl ?? '').filter(Boolean), 'jobspy');
    return out;
  },
};

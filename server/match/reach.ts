/**
 * Can Bureau apply to this job at all? Answered from the links alone, before anything is paid for.
 * The matcher uses it as a free filter (so an unreachable job never takes a scoring call or a daily pick),
 * and the worker checks it again just before writing.
 */

const EMAIL_RE = /^[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[a-z]{2,}$/i;

/** Sites Bureau never applies on (logged-in automation breaks their terms); the form engine refuses them too. */
export const NOT_AUTOMATED = /^https?:\/\/([a-z0-9-]+\.)*(linkedin|indeed)\.[a-z.]+\//i;
/** A discussion thread (HN "Who is hiring", Reddit) holds no form; with no email in it, there is nothing to send. */
export const THREAD_PAGE = /^https?:\/\/(news\.ycombinator\.com\/item|(www\.|old\.)?reddit\.com\/r\/)/i;
/**
 * Remote-job boards whose listing pages only link out to the employer (first live night: none of seven went through;
 * Cloudflare walls or an off-site apply button). Used when the resolver found no employer form for the listing.
 */
export const LINK_OUT_BOARD = /^https?:\/\/(www\.)?(remoteok\.com|weworkremotely\.com|himalayas\.app|jobicy\.com|4dayweek\.io|workingnomads\.com|remotive\.com|jobspresso\.co|python\.org\/jobs|larajobs\.com)\//i;
/** Boards that always put a bot check in front of their job pages (seen live), which Bureau never solves. */
export const BOT_WALLED = /^https?:\/\/([a-z0-9-]+\.)*(rozee\.pk)\//i;

/** The link Bureau would open: the employer's own form when the resolver found one, else the listing. */
export function applyTarget(url: string, applyUrl: string | null): string {
  // Canonical links stored before the case fix lowercased Ashby slugs: when the two differ only in case, the original works.
  return applyUrl && applyUrl.toLowerCase() === url.toLowerCase() ? url : applyUrl || url;
}

export const hasApplyEmail = (email: string | null | undefined): boolean => !!email && EMAIL_RE.test(email);

/** Why no automatic route can reach this job, judged from its form link; null when the link may work. */
export function unreachableLink(url: string): string | null {
  let host = url;
  try {
    host = new URL(url).hostname;
  } catch {
    /* keep the raw text */
  }
  if (NOT_AUTOMATED.test(url)) return `It applies only through ${host}, which Bureau never automates. Apply there yourself if you want it.`;
  if (THREAD_PAGE.test(url)) return 'The posting is a discussion thread with no form and no email to apply to. Use the link in the post yourself if you want it.';
  if (LINK_OUT_BOARD.test(url)) return `${host} only links out to the employer, and Bureau found no employer form for it. Apply from the listing yourself if you want it.`;
  if (BOT_WALLED.test(url)) return `${host} puts a bot check in front of the page, which Bureau never solves. Apply there yourself if you want it.`;
  return null;
}

/** Why Bureau can't apply to this job by any route; null when an email or a usable form link exists. */
export function unreachable(job: { url: string; applyUrl: string | null; applyEmail: string | null }): string | null {
  if (hasApplyEmail(job.applyEmail)) return null;
  return unreachableLink(applyTarget(job.url, job.applyUrl));
}

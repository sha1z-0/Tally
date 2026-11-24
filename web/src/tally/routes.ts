/**
 * Six tabs replace fifteen pages. Until each tab's new screen is built, it hosts the old
 * pages it absorbs as sub-pages (`?sub=`), so every old screen stays reachable.
 * Pure functions only: scripts/checks/a10-ui.ts tests them without a browser.
 */

export type TabId = 'today' | 'applications' | 'campaigns' | 'inbox' | 'profile' | 'settings';

/** Old page ids, which are still the components that render. */
export type PageId =
  | 'overview'
  | 'questions'
  | 'pipeline'
  | 'leads'
  | 'jobs'
  | 'studio'
  | 'dispatch'
  | 'campaigns'
  | 'digests'
  | 'inbox'
  | 'learning'
  | 'profile'
  | 'settings'
  | 'sources'
  | 'forms'
  | 'agents'
  | 'welcome';

export const TABS: { id: TabId; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: 'applications', label: 'Applications' },
  { id: 'campaigns', label: 'Campaigns' },
  { id: 'inbox', label: 'Inbox' },
  { id: 'profile', label: 'Profile' },
  { id: 'settings', label: 'Settings' },
];

/** The five tabs on a phone's bottom bar; Settings is reached from the top bar. */
export const PHONE_TABS: TabId[] = ['today', 'applications', 'campaigns', 'inbox', 'profile'];

/** Interim sub-pages per tab. The first is the default. */
export const SUBS: Record<TabId, { id: PageId; label: string }[]> = {
  today: [
    { id: 'overview', label: 'Today' },
    { id: 'questions', label: 'Questions' },
  ],
  applications: [
    { id: 'pipeline', label: 'Applications' },
    { id: 'leads', label: 'Leads' },
    { id: 'jobs', label: 'All jobs' },
    { id: 'studio', label: 'Drafts' },
    { id: 'dispatch', label: 'Sending' },
  ],
  campaigns: [
    { id: 'campaigns', label: 'Campaigns' },
    { id: 'digests', label: 'Reports' },
  ],
  inbox: [
    { id: 'inbox', label: 'Replies' },
    { id: 'learning', label: 'Interview prep' },
  ],
  profile: [
    { id: 'profile', label: 'Profile' },
    { id: 'learning', label: 'Weekly gaps' },
  ],
  settings: [
    { id: 'settings', label: 'Settings' },
    { id: 'sources', label: 'Sources' },
    { id: 'forms', label: 'Forms' },
    { id: 'agents', label: 'API and agents' },
  ],
};

const isTab = (p: string): p is TabId => TABS.some((t) => t.id === p);

/** Where each old route now lives. A plan link to Learning opens Interview prep; anything else there opens Skills. */
function oldRoute(path: string, params: URLSearchParams): { tab: TabId; sub: PageId } | null {
  switch (path) {
    case '':
    case 'overview':
      return { tab: 'today', sub: 'overview' };
    case 'questions':
      return { tab: 'today', sub: 'questions' };
    case 'pipeline':
      return { tab: 'applications', sub: 'pipeline' };
    case 'jobs':
      return { tab: 'applications', sub: 'jobs' };
    case 'studio':
      return { tab: 'applications', sub: 'studio' };
    case 'dispatch':
      return { tab: 'applications', sub: 'dispatch' };
    case 'digests':
      return { tab: 'campaigns', sub: 'digests' };
    case 'learning':
      return params.has('plan') ? { tab: 'inbox', sub: 'learning' } : { tab: 'profile', sub: 'learning' };
    case 'sources':
      return { tab: 'settings', sub: 'sources' };
    case 'forms':
      return { tab: 'settings', sub: 'forms' };
    case 'agents':
      return { tab: 'settings', sub: 'agents' };
    default:
      return null;
  }
}

export interface Resolved {
  /** The tab to highlight, or 'welcome' for the setup flow. */
  tab: TabId | 'welcome';
  /** The page component to render. */
  page: PageId;
  params: URLSearchParams;
  /** Set when the address should be rewritten (an old route or an unknown one). */
  canonical: string | null;
}

const hashOf = (path: string, params: URLSearchParams) => {
  const q = params.toString();
  return `${path}${q ? `?${q}` : ''}`;
};

/** Turn the part of the address after `#/` into the tab and page to show. */
export function resolve(raw: string): Resolved {
  const [path = '', query = ''] = raw.replace(/^#?\/?/, '').split('?');
  const params = new URLSearchParams(query);

  if (path === 'welcome') return { tab: 'welcome', page: 'welcome', params, canonical: null };

  if (isTab(path)) {
    const subs = SUBS[path];
    const asked = params.get('sub');
    const sub = subs.find((s) => s.id === asked) ?? subs[0];
    if (asked && asked !== sub.id) {
      params.delete('sub');
      return { tab: path, page: sub.id, params, canonical: hashOf(path, params) };
    }
    if (asked === subs[0].id) {
      params.delete('sub');
      return { tab: path, page: sub.id, params, canonical: hashOf(path, params) };
    }
    return { tab: path, page: sub.id, params, canonical: null };
  }

  const old = oldRoute(path, params) ?? { tab: 'today' as const, sub: 'overview' as const };
  if (old.sub !== SUBS[old.tab][0].id) params.set('sub', old.sub);
  return { tab: old.tab, page: old.sub, params, canonical: hashOf(old.tab, params) };
}

/** The address of one of a tab's sub-pages. */
export function subHref(tab: TabId, sub: PageId): string {
  return sub === SUBS[tab][0].id ? `#/${tab}` : `#/${tab}?sub=${sub}`;
}

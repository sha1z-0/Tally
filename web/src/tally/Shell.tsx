import type { ReactNode } from 'react';
import { APP_NAME } from '../brand';
import type { Shell as ShellData } from '../api';
import { clock } from '../kit';
import { Logo } from './components';
import { PHONE_TABS, SUBS, TABS, subHref, type PageId, type TabId } from './routes';

export interface ShellCounts {
  today: number;
  campaigns: number;
  inbox: number;
  /** Leads waiting on the owner (drafts ready, follow-ups due): the Leads tab's count. */
  leads?: number;
}

/** What the agent is doing, in one or two words, for the rail and the phone bar. */
export function runState(s: ShellData | undefined): { word: string; tone: 'on' | 'off' | 'hot'; detail: string } {
  if (!s) return { word: 'Loading', tone: 'off', detail: '' };
  const active = s.campaigns.filter((c) => c.status === 'active');
  if (s.kill) return { word: 'Stopped', tone: 'hot', detail: 'Everything is stopped' };
  if (!active.length) return { word: 'Paused', tone: 'off', detail: s.campaigns.length ? 'No campaign is running' : 'No campaigns yet' };
  const rehearsing = active.every((c) => c.dryRun);
  const n = active.length === 1 ? '1 campaign' : `${active.length} campaigns`;
  return { word: rehearsing ? 'Rehearsing' : 'Running', tone: 'on', detail: n };
}

function Badge({ n, hot }: { n: number; hot?: boolean }) {
  if (!n) return null;
  return <span className={`t-count-badge t-num ${hot ? 'hot' : ''}`}>{n}</span>;
}

/** Tabs whose first screen is the new design. */
const BUILT: TabId[] = ['today', 'campaigns', 'inbox', 'profile', 'settings'];

const countFor =(tab: TabId, c: ShellCounts) => (tab === 'today' ? c.today : tab === 'campaigns' ? c.campaigns : tab === 'inbox' ? c.inbox : 0);

/**
 * The frame around every screen: a text-only rail on a desk; a top bar and a five-tab
 * bottom bar on a phone. `stop` is the kill switch, rendered alone at the bottom of the rail.
 */
export function Shell({
  tab,
  page,
  shell,
  counts,
  stop,
  footLinks,
  banner,
  children,
}: {
  tab: TabId | 'welcome';
  page: PageId;
  shell: ShellData | undefined;
  counts: ShellCounts;
  stop: ReactNode;
  footLinks: ReactNode;
  banner?: ReactNode;
  children: ReactNode;
}) {
  const state = runState(shell);
  const subs = tab === 'welcome' ? [] : SUBS[tab];
  // The setup wizard is its own full-screen flow: the logo and a way out, nothing else.
  if (tab === 'welcome')
    return (
      <div className="t-solo">
        <header className="t-solo-top">
          <a className="t-brand" href="#/today" aria-label={`${APP_NAME}, Today`}>
            <Logo />
            {APP_NAME}
          </a>
          <div className="t-foot-links">{footLinks}</div>
        </header>
        <main className="t-solo-main" id="main">
          {children}
        </main>
      </div>
    );
  return (
    <div className="t-app">
      <a className="t-skip btn" href="#main">
        Skip to content
      </a>
      <aside className="t-rail">
        <a className="t-brand" href="#/today" aria-label={`${APP_NAME}, Today`}>
          <Logo />
          {APP_NAME}
        </a>
        <nav className="t-nav" aria-label="Main">
          {TABS.map((t) => (
            <a key={t.id} href={`#/${t.id}`} aria-current={tab === t.id ? 'page' : undefined}>
              {t.label}
              <Badge n={countFor(t.id, counts)} hot={t.id === 'today'} />
            </a>
          ))}
        </nav>
        <div className="t-foot">
          <div className="t-state">
            <i className={`t-sq ${state.tone === 'on' ? '' : state.tone}`} aria-hidden="true" />
            {state.word}
          </div>
          {state.detail ? <div>{state.detail}</div> : null}
          {shell?.nextApplyAt && state.tone === 'on' ? (
            <div>
              Next application <span className="t-fig">{clock(shell.nextApplyAt)}</span>
            </div>
          ) : null}
          <div className="t-foot-links">{footLinks}</div>
          {stop ? <div className="t-stop">{stop}</div> : null}
        </div>
      </aside>

      <header className="t-ptop">
        <a className="t-brand" href="#/today" aria-label={`${APP_NAME}, Today`}>
          <Logo size={22} />
          {APP_NAME}
        </a>
        <span className="t-state">
          <i className={`t-sq ${state.tone === 'on' ? '' : state.tone}`} aria-hidden="true" />
          {state.word}
        </span>
        {stop ? <div className="t-stop">{stop}</div> : null}
        <a className="t-settings" href="#/settings" aria-current={tab === 'settings' ? 'page' : undefined}>
          Settings
        </a>
      </header>

      <main className="t-main" id="main">
        {banner}
        {/* A tab whose new screen is built carries its own tabs; the old pages it still hosts show these, so there is a way back. */}
        {subs.length > 1 && !(BUILT.includes(tab as TabId) && page === subs[0].id) ? (
          <nav className="t-subnav" aria-label="In this tab">
            {subs.map((s) => (
              <a key={s.id} href={subHref(tab as TabId, s.id)} aria-current={s.id === page ? 'page' : undefined}>
                {s.label}
                {s.id === 'leads' && counts.leads ? <span className="t-num hot">{counts.leads}</span> : null}
              </a>
            ))}
          </nav>
        ) : null}
        {children}
      </main>

      <nav className="t-pbar" aria-label="Main, phone">
        {PHONE_TABS.map((id) => {
          const t = TABS.find((x) => x.id === id)!;
          const n = countFor(id, counts);
          return (
            <a key={id} href={`#/${id}`} aria-current={tab === id ? 'page' : undefined}>
              <span className={`t-count-badge t-num ${id === 'today' && n ? 'hot' : ''}`}>{n || ' '}</span>
              {t.label}
            </a>
          );
        })}
      </nav>
    </div>
  );
}

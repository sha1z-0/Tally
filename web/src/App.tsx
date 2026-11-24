import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Square } from 'lucide-react';
import { api, del, loadSession, post, setCsrf, useLiveInvalidation, type Session, type Shell } from './api';
import { Btn, Field, Modal, useToast } from './ui';
import { until } from './kit';
import { APP_NAME } from './brand';
import { Logo } from './tally/components';
import { Shell as Frame } from './tally/Shell';
import { resolve, SUBS, TABS, type PageId, type Resolved } from './tally/routes';
import Today from './tally/Today';
import Jobs from './pages/Jobs';
import Studio from './pages/Studio';
import Dispatch from './pages/Dispatch';
import Applications from './tally/Applications';
import Leads from './tally/Leads';
import ProfilePage from './tally/Profile';
import Sources from './pages/Sources';
import SettingsPage from './tally/Settings';
import Campaigns from './tally/Campaigns';
import Questions from './pages/Questions';
import Inbox from './tally/Inbox';
import Digests from './pages/Digests';
import Learning from './pages/Learning';
import Forms from './pages/Forms';
import Agents from './pages/Agents';
import Welcome from './pages/Welcome';

/** Each page id's screen: the new Tally screens, and the old pages a tab hosts until its own is built. */
const PAGES: Record<PageId, () => React.JSX.Element | null> = {
  overview: Today,
  questions: Questions,
  pipeline: Applications,
  leads: Leads,
  jobs: Jobs,
  studio: Studio,
  dispatch: Dispatch,
  campaigns: Campaigns,
  digests: Digests,
  inbox: Inbox,
  learning: Learning,
  profile: ProfilePage,
  settings: SettingsPage,
  sources: Sources,
  forms: Forms,
  agents: Agents,
  welcome: Welcome,
};

/** Pages that show the run state themselves, so the live line stays off. */
const BANDED: PageId[] = ['overview', 'campaigns', 'welcome'];

/** Read the address; old routes are rewritten in place to their new tab. */
function readRoute(): Resolved {
  const r = resolve(window.location.hash);
  if (r.canonical !== null) window.history.replaceState(null, '', `#/${r.canonical}`);
  return r;
}

function useResolved(): Resolved {
  const [route, setRoute] = useState(readRoute);
  useEffect(() => {
    const on = () => setRoute(readRoute());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

/** The page being shown and the address's query parameters. */
export function useRoute(): [string, URLSearchParams] {
  const r = useResolved();
  return [r.page, r.params];
}

export function go(path: string) {
  window.location.hash = `/${path}`;
}

/** Change one query parameter on the current route (null removes it). */
export function setParam(key: string, value: string | null) {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [path, query] = raw.split('?');
  const p = new URLSearchParams(query ?? '');
  if (value === null) p.delete(key);
  else p.set(key, value);
  const q = p.toString();
  window.location.hash = `/${path || 'today'}${q ? `?${q}` : ''}`;
}

const prefersDark = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-color-scheme: dark)').matches;

/** Light or dark. With nothing saved it follows the device. */
function useTheme() {
  const [theme, setTheme] = useState<string | null>(() => {
    try {
      return localStorage.getItem('bureau.theme');
    } catch {
      return null;
    }
  });
  const dark = theme === 'dark' || (theme === null && prefersDark());
  useEffect(() => {
    if (theme) document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;
    try {
      if (theme) localStorage.setItem('bureau.theme', theme);
      else localStorage.removeItem('bureau.theme');
    } catch {
      /* private mode */
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#0b0b0b' : '#ffffff');
  }, [theme, dark]);
  return { dark, toggle: () => setTheme(dark ? 'light' : 'dark') };
}

/** Live state and badge counts for the shell; refreshed by the event stream. */
export function useShell(enabled = true) {
  return useQuery({ queryKey: ['shell'], queryFn: () => api<Shell>('/api/shell'), enabled, refetchInterval: 20_000 });
}

function LockScreen({ onUnlock }: { onUnlock: (s: Session) => void }) {
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  return (
    <div className="lock-screen">
      <form
        className="lock-card"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            const s = await post<Session>('/api/auth/login', { passphrase: pass });
            setCsrf(s.csrf);
            onUnlock(s);
          } catch (err) {
            toast.error(err);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Logo size={44} />
        <h1 style={{ fontSize: '1.75rem', fontWeight: 700, letterSpacing: '-0.03em' }}>{APP_NAME} is locked</h1>
        <p className="muted" style={{ margin: 0 }}>
          Enter your passphrase to open it.
        </p>
        <input className="input" type="password" autoFocus autoComplete="current-password" value={pass} onChange={(e) => setPass(e.target.value)} aria-label="Passphrase" />
        <Btn variant="primary" busy={busy} type="submit" style={{ width: '100%' }}>
          Unlock
        </Btn>
      </form>
    </div>
  );
}

/** The kill switch. Always reachable while anything runs. */
export function KillSwitch({ size, label = 'Stop everything' }: { size?: 'sm'; label?: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const toast = useToast();
  const qc = useQueryClient();
  const kill = useMutation({
    mutationFn: () => post<{ ms: number; settled: boolean }>('/api/kill', { reason: reason.trim() || undefined }),
    onSuccess: (r) => {
      setOpen(false);
      setReason('');
      toast.success(`Everything is stopped (${(r.ms / 1000).toFixed(1)} s). Campaigns stay paused until you resume one.`);
      qc.invalidateQueries();
    },
    onError: toast.error,
  });
  return (
    <>
      <Btn size={size} className="danger kill" onClick={() => setOpen(true)} data-testid="kill-switch">
        <Square /> {label}
      </Btn>
      {open ? (
        <Modal
          title="Stop everything now?"
          onClose={() => setOpen(false)}
          footer={
            <>
              <Btn variant="ghost" onClick={() => setOpen(false)}>
                Keep running
              </Btn>
              <Btn variant="primary" busy={kill.isPending} onClick={() => kill.mutate()} data-testid="kill-confirm">
                <Square /> Stop everything
              </Btn>
            </>
          }
        >
          <p style={{ margin: 0 }}>The form in progress is closed without submitting, every campaign pauses, and nothing more is sent until you resume a campaign.</p>
          <Field label="Reason (optional)" help="Shown in the activity log and the digest.">
            <input className="input" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Checking the letters before going on" />
          </Field>
        </Modal>
      ) : null}
    </>
  );
}

/** One line on every other page while a campaign runs, with the kill switch. */
function LiveBar({ shell }: { shell: Shell }) {
  const toast = useToast();
  const qc = useQueryClient();
  const clear = useMutation({
    mutationFn: () => del('/api/kill'),
    onSuccess: () => {
      toast.success('Kill switch cleared. Resume a campaign to carry on.');
      qc.invalidateQueries();
    },
    onError: toast.error,
  });
  if (shell.kill) {
    return (
      <div className="livebar killed" role="status">
        <span className="live-dot" aria-hidden="true" />
        <span className="text">
          Everything is stopped: {shell.kill.reason}. {shell.stopFile ? 'Delete data/STOP to clear it.' : 'Campaigns stay paused until you resume one.'}
        </span>
        {shell.stopFile ? null : (
          <Btn size="sm" busy={clear.isPending} onClick={() => clear.mutate()}>
            Clear
          </Btn>
        )}
      </div>
    );
  }
  const active = shell.campaigns.filter((c) => c.status === 'active');
  if (!active.length && !shell.current) return null;
  const name = active.length === 1 ? active[0].name : `${active.length} campaigns`;
  const mode = active.length && active.every((c) => c.dryRun) ? 'rehearsing' : 'live';
  const what = shell.current
    ? `Applying to ${shell.current.title ?? 'a role'}${shell.current.company ? ` at ${shell.current.company}` : ''}: ${shell.current.step.toLowerCase()}.`
    : shell.nextApplyAt
      ? `Next application ${until(shell.nextApplyAt)}.`
      : 'Waiting for the next job.';
  return (
    <div className="livebar" role="status">
      <span className="live-dot" aria-hidden="true" />
      <span className="text">
        <a href="#/campaigns" style={{ fontWeight: 600, textDecoration: 'none' }}>
          {name} is {mode}.
        </a>{' '}
        {what}
      </span>
      <span className="hide-phone">
        <KillSwitch size="sm" label="Stop" />
      </span>
    </div>
  );
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const route = useResolved();
  const theme = useTheme();
  useLiveInvalidation();

  useEffect(() => {
    loadSession().then(setSession);
    const onLocked = () => setSession((s) => (s ? { ...s, locked: true } : s));
    window.addEventListener('bureau:locked', onLocked);
    return () => window.removeEventListener('bureau:locked', onLocked);
  }, []);

  const unlocked = !!session && !session.locked;
  const shell = useShell(unlocked);

  // A fresh install opens the setup wizard once; leaving it is always allowed.
  // A deep link (an alert's message or plan) is never hijacked: only a plain start does.
  const sentToWelcome = useRef(!/^#?\/?((overview|today)\/?)?$/.test(window.location.hash));
  useEffect(() => {
    if (shell.data?.onboarding.firstRun && !sentToWelcome.current && route.page !== 'welcome') {
      sentToWelcome.current = true;
      go('welcome');
    }
  }, [shell.data?.onboarding.firstRun, route.page]);

  useEffect(() => {
    const tab = TABS.find((t) => t.id === route.tab);
    const sub = tab ? SUBS[tab.id].find((x) => x.id === route.page && x.id !== SUBS[tab.id][0].id) : null;
    const label = route.tab === 'welcome' ? 'Set up' : sub ? `${sub.label}, ${tab!.label}` : (tab?.label ?? '');
    document.title = label ? `${label} | ${APP_NAME}` : APP_NAME;
  }, [route.tab, route.page]);

  if (!session) return null;
  if (session.locked) return <LockScreen onUnlock={setSession} />;

  const Page = PAGES[route.page];
  const s = shell.data;
  const c = s?.counts;
  const running = !!s && (s.live || !!s.current);
  const counts = {
    today: c?.today ?? 0,
    campaigns: s?.campaigns.filter((x) => x.status === 'active').length ?? 0,
    inbox: c?.inbox ?? 0,
    leads: c?.leads ?? 0,
  };

  const footLinks = (
    <>
      <button type="button" className="t-textbtn" onClick={theme.toggle}>
        {theme.dark ? 'Light mode' : 'Dark mode'}
      </button>
      {session.passphrase ? (
        <button
          type="button"
          className="t-textbtn"
          onClick={async () => {
            await post('/api/auth/logout');
            setSession(await loadSession(true));
          }}
        >
          Lock
        </button>
      ) : null}
    </>
  );

  return (
    <Frame
      tab={route.tab}
      page={route.page}
      shell={s}
      counts={counts}
      stop={running && !s?.kill ? <KillSwitch size="sm" /> : null}
      footLinks={footLinks}
      banner={s && !BANDED.includes(route.page) && (running || s.kill) ? <LiveBar shell={s} /> : null}
    >
      <Page />
    </Frame>
  );
}

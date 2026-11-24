import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, del, post, put, CATEGORY_LABEL, type Campaign, type LeadsConfig, type LeadSignalKind, type StepRow } from '../api';
import { go, setParam, useRoute } from '../App';
import { clock, day, plain, stamp, until } from '../kit';
import { Btn, Switch, ago, useToast } from '../ui';
import { CampaignEditor, STEP_LABEL, useCampaigns } from '../pages/Campaigns';
import { LinkTabs, Rows } from './components';
import { Results } from './Results';
import './campaigns.css';

/* Campaigns: the list on the left, one campaign open on the right. docs/build/TALLY-PLAN.md, section 5. */

type CampTab = 'settings' | 'reports' | 'sources';

const usd = (n: number) => `$${n.toFixed(2)}`;
const PICKED = ['selected', 'writing', 'written', 'filling', 'verified', 'needs_you'] as const;

/** The state of a campaign in a few words, for the list. */
function stateLine(c: Campaign): { text: string; on: boolean } {
  const st = c.stats;
  if (c.status === 'active') {
    const verb = st.dryRun.active ? 'Rehearsing' : 'Running';
    return { text: st.activeHours.open ? `${verb}, until ${c.config.activeHours.end}` : `${verb}, starts again at ${clock(st.activeHours.nextOpenAt)}`, on: true };
  }
  if (c.status === 'paused') return { text: c.meta.statusReason ? `Paused: ${c.meta.statusReason}` : 'Paused', on: false };
  if (c.status === 'draft') return { text: 'Not started', on: false };
  return { text: `Ended ${day(c.endsAt)}`, on: false };
}

/** One sentence under the open campaign's name. */
function headline(c: Campaign): string {
  const st = c.stats;
  const hours = `Applies between ${c.config.activeHours.start} and ${c.config.activeHours.end}.`;
  if (c.status === 'active') {
    const since = st.dryRun.active ? `Rehearsing, day ${st.dryRun.day} of ${st.dryRun.days}: forms are filled and checked but not sent.` : `Running${st.dryRun.liveSince ? ` since ${day(st.dryRun.liveSince)}` : ''}.`;
    const next = st.today.room <= 0 && st.today.cap > 0 ? ` Today's ${st.today.cap} are done.` : st.nextApplyAt ? ` Next application ${until(st.nextApplyAt)}.` : '';
    return `${since}${next} ${hours}`;
  }
  if (c.status === 'paused') return `Paused${c.meta.statusReason ? `: ${c.meta.statusReason}` : ''}. ${hours}`;
  if (c.status === 'draft') return `Ready to start. Runs ${day(c.startsAt)} to ${day(c.endsAt)}.`;
  return `Ended ${day(c.endsAt)}.`;
}

function useAction() {
  const toast = useToast();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'start' | 'pause' | 'resume' | 'end' }) => post<Campaign>(`/api/campaigns/${id}/${action}`),
    onSuccess: (c, v) => {
      qc.invalidateQueries();
      toast.success({ start: `${c.name} has started.`, pause: `${c.name} is paused.`, resume: `${c.name} is running again.`, end: `${c.name} has ended. The final report is under Reports.` }[v.action]);
    },
    onError: toast.error,
  });
}

function tabHref(id: string, tab: CampTab) {
  return `#/campaigns?id=${encodeURIComponent(id)}${tab === 'settings' ? '' : `&tab=${tab}`}`;
}

/* ── The open campaign ──────────────────────────────────────────────── */

/* ── Leads settings ───────────────────────────────────────────────── */

const LEADS_OFF: LeadsConfig = { enabled: false, perDay: 10, followUpDays: 7, signals: { roles_growth: true, news: true, yc: true, hn: true, field_roles: false } };
const leadsOf = (c: Campaign): LeadsConfig => ({ ...LEADS_OFF, ...(c.config.leads ?? {}), signals: { ...LEADS_OFF.signals, ...(c.config.leads?.signals ?? {}) } });

const SIGNALS: { id: LeadSignalKind; label: string; help: string; short: string }[] = [
  { id: 'roles_growth', label: 'Open roles growing', help: 'More roles on their careers board than at an earlier check', short: 'open roles growing' },
  { id: 'news', label: 'Funding or a launch', help: 'Found in public news, with the article linked', short: 'funding or a launch in public news' },
  { id: 'yc', label: 'Y Combinator batch', help: 'Listed with Y Combinator startups', short: 'a Y Combinator batch' },
  { id: 'hn', label: '"Who is hiring" posts', help: 'The company posted in a monthly hiring thread', short: '"Who is hiring" posts' },
  { id: 'field_roles', label: 'Roles in your field, none an exact match', help: 'Off: these companies stay out of Leads', short: 'roles in your field' },
];

/** Today's lead sends and the owner's mailbox, from the leads list. */
function useLeadsDay() {
  return useQuery({ queryKey: ['leads', 'day'], queryFn: () => api<{ sentToday: number; cap: number; mailbox: { connected: boolean; from: string | null } }>('/api/leads?limit=1'), refetchInterval: 30_000 });
}

function LeadsRows({ c }: { c: Campaign }) {
  const l = leadsOf(c);
  const day = useLeadsDay();
  const on = SIGNALS.filter((s) => l.signals[s.id]).map((s) => s.short);
  const list = on.length > 1 ? `${on.slice(0, -1).join(', ')}, ${on[on.length - 1]}` : (on[0] ?? 'none');
  return (
    <Rows
      rows={
        l.enabled
          ? [
              ['Find leads', 'On. Drafts wait for your Send; nothing goes out by itself.'],
              ['Emails a day', `${l.perDay}, counted apart from applications`],
              ['Drafts a day', `Up to ${l.perDay}, and none while ${l.perDay} wait for you; each costs a little AI spend`],
              ['Follow-up', `Suggested after ${l.followUpDays} days without a reply`],
              ['Signals that count', list.charAt(0).toUpperCase() + list.slice(1)],
              ['Contacts', "Public addresses only, from the company's own site or posting"],
              ['Sends from', day.data?.mailbox.from ? `Your mailbox, ${day.data.mailbox.from}` : 'Your mailbox, once one is connected in Settings, Email'],
            ]
          : [['Find leads', 'Off. Turn it on to find companies worth a short email; drafts wait for your Send.']]
      }
    />
  );
}

function LeadsEditor({ c, onDone }: { c: Campaign; onDone: () => void }) {
  const toast = useToast();
  const qc = useQueryClient();
  const [l, setL] = useState<LeadsConfig>(leadsOf(c));
  const save = useMutation({
    mutationFn: () => put<Campaign>(`/api/campaigns/${c.id}`, { config: { leads: l } }),
    onSuccess: () => (qc.invalidateQueries({ queryKey: ['campaigns'] }), qc.invalidateQueries({ queryKey: ['leads'] }), toast.success('Saved.'), onDone()),
    onError: toast.error,
  });
  const num = (v: string, min: number, max: number, fallback: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return (
    <div className="t-camp-settings t-leads-edit">
      <section>
        <h2>
          Leads <span>Cold emails to companies that look like they are hiring people like you</span>
        </h2>
        <dl className="t-rows">
          <div>
            <dt>Find leads</dt>
            <dd>
              <label className="t-leads-switch">
                <Switch label="Find leads" checked={l.enabled} onChange={(v) => setL({ ...l, enabled: v })} />
                {l.enabled ? 'On' : 'Off'}
              </label>
              <small>Tally finds the companies and writes a draft. You read each one and press Send.</small>
            </dd>
          </div>
          <div>
            <dt>Emails a day</dt>
            <dd>
              <span className="t-leads-num">
                <input className="input" type="number" min={0} max={50} value={l.perDay} onChange={(e) => setL({ ...l, perDay: num(e.target.value, 0, 50, l.perDay) })} aria-label="Lead emails a day" />
                at most, from your own mailbox
              </span>
              <small>Counted apart from applications. Sending stops for the day when this is reached, and no more drafts are written that day.</small>
            </dd>
          </div>
          <div>
            <dt>Suggest a follow-up after</dt>
            <dd>
              <span className="t-leads-num">
                <input className="input" type="number" min={1} max={60} value={l.followUpDays} onChange={(e) => setL({ ...l, followUpDays: num(e.target.value, 1, 60, l.followUpDays) })} aria-label="Days before a follow-up" />
                days without a reply
              </span>
              <small>One follow-up per company. It is a draft like the first, and you send it.</small>
            </dd>
          </div>
          <div>
            <dt>Signals that count</dt>
            <dd>
              <ul className="t-leads-signals">
                {SIGNALS.map((s) => (
                  <li key={s.id}>
                    <label>
                      <input type="checkbox" checked={l.signals[s.id]} onChange={(e) => setL({ ...l, signals: { ...l.signals, [s.id]: e.target.checked } })} />
                      <span>
                        {s.label}
                        <small>{s.id === 'field_roles' && l.signals[s.id] ? 'Companies whose roles in your field were all set aside' : s.help}</small>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </dd>
          </div>
          <div>
            <dt>Always</dt>
            <dd>
              <b>Public addresses only</b>
              <small>From the company's own site or posting. No guessed addresses, so some leads wait without a contact.</small>
              <b className="t-leads-always">Your real facts only</b>
              <small>Every line about you comes from your profile, and every reason names its source.</small>
            </dd>
          </div>
        </dl>
      </section>
      <div className="t-camp-save">
        <span className="t-fine">Changes apply from the next scout.</span>
        <span className="t-ask-actions">
          <Btn variant="quiet" onClick={onDone}>
            Cancel
          </Btn>
          <Btn variant="primary" busy={save.isPending} onClick={() => save.mutate()}>
            Save
          </Btn>
        </span>
      </div>
    </div>
  );
}

function SettingsTab({ c }: { c: Campaign }) {
  const [edit, setEdit] = useState(false);
  const [editLeads, setEditLeads] = useState(false);
  const cfg = c.config;
  const leadsOn = leadsOf(c).enabled;
  if (edit) return <CampaignEditor campaign={c} onDone={() => setEdit(false)} onCancel={() => setEdit(false)} startLabel={c.status === 'paused' ? 'Save and resume' : 'Save and start'} />;
  if (editLeads) return <LeadsEditor c={c} onDone={() => setEditLeads(false)} />;
  return (
    <div className="t-camp-settings">
      <section>
        <h2>What to look for</h2>
        <Rows
          rows={[
            ['Roles', cfg.roles.join(', ') || 'Every role in its categories'],
            ['Categories', cfg.categories.map((x) => CATEGORY_LABEL[x] ?? x).join(', ') || 'All of yours'],
            ['Where', cfg.remoteOnly ? 'Remote only' : cfg.locations.join(', ') || 'Anywhere'],
            ['Posted within', `${cfg.maxAgeDays} days`],
          ]}
        />
      </section>
      <section>
        <h2>How to pick</h2>
        <Rows
          rows={[
            ['Lowest match', `${cfg.minScore} out of 100`],
            ['Stretch', plain(cfg.stretchLevel)],
            ['Writing', (cfg.writingMode ?? 'volume') === 'volume' ? 'Volume' : 'Quality: writes, checks and rewrites'],
            [
              'By hand',
              (cfg.byHandFrom ?? 'off') === 'off'
                ? 'None: every job applies itself'
                : `${cfg.byHandFrom === 'S' ? 'S grade' : cfg.byHandFrom === 'A' ? 'A and S grades' : 'B grade and up'}, ${cfg.byHandHours ? `${cfg.byHandHours} hours each` : 'no time limit'}`,
            ],
            ['Applies by', [cfg.channels.forms && 'the company form', cfg.channels.email && 'email', cfg.channels.agent && 'the browser agent'].filter(Boolean).join(', ')],
            ['Questions it cannot answer', cfg.onUnknownQuestion === 'skip' ? 'Skip the job and ask me' : 'Keep the job for me'],
          ]}
        />
      </section>
      <section>
        <div className="t-leads-head">
          <h2>
            Leads <span>Cold emails to companies that look like they are hiring people like you</span>
          </h2>
          {c.status !== 'ended' ? (
            <Btn size="sm" variant="quiet" onClick={() => setEditLeads(true)}>
              Change
            </Btn>
          ) : null}
        </div>
        <LeadsRows c={c} />
      </section>
      <section>
        <h2>Limits</h2>
        <Rows
          rows={[
            ['Applications a day', String(cfg.dailyCap)],
            ['Budget', cfg.budgetUsd ? usd(cfg.budgetUsd) : 'No campaign limit'],
            ['Hours', `${cfg.activeHours.start} to ${cfg.activeHours.end} ${cfg.activeHours.tz}`],
            ['Gap between applications', `${cfg.pacingMinutes.min} to ${cfg.pacingMinutes.max} minutes`],
            ['Same company again after', leadsOn ? `${cfg.companyCooldownDays} days for applications, 90 for lead emails; each counts the other` : `${cfg.companyCooldownDays} days`],
            ['Rehearsal', `${cfg.dryRunDays} days`],
            ['Follow-up', cfg.followUpDays ? `After ${cfg.followUpDays} days` : 'Off'],
            ['Dates', `${day(cfg.startsAt)} to ${day(cfg.endsAt)}`],
          ]}
        />
      </section>
      {c.status !== 'ended' ? (
        <div className="t-camp-save">
          <span className="t-fine">Changes apply from the next scout.</span>
          <Btn variant="primary" onClick={() => setEdit(true)}>
            Change settings
          </Btn>
        </div>
      ) : null}
    </div>
  );
}

function ReportsTab({ c }: { c: Campaign }) {
  const steps = useQuery({ queryKey: ['campaigns', c.id, 'steps'], queryFn: () => api<{ steps: StepRow[] }>(`/api/campaigns/${c.id}/steps?limit=40`) });
  const [all, setAll] = useState(false);
  const list = steps.data?.steps ?? [];
  return (
    <div>
      <Results campaignId={c.id} />
      <p className="t-fine">
        A daily report goes out by Telegram and email. <a href="#/campaigns?sub=digests">Read past reports, or send today's now</a>.
      </p>
      <section>
        <h2>Recent work</h2>
        {list.length ? (
          <ul className="t-log">
            {(all ? list : list.slice(0, 12)).map((s) => (
              <li key={s.id}>
                <time className="t-fig" dateTime={s.ts}>
                  {stamp(s.ts)}
                </time>
                {STEP_LABEL[s.step] ?? plain(s.step)}
                {s.status && s.status !== 'ok' ? `: ${plain(s.status).toLowerCase()}` : ''}
                {s.jobId ? (
                  <>
                    {'. '}
                    <a href={`#/applications?job=${encodeURIComponent(s.jobId)}`}>Open the job</a>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="t-calm">Each step of each application is logged here as it happens.</p>
        )}
        {list.length > 12 ? (
          <button type="button" className="t-textbtn t-more" onClick={() => setAll((v) => !v)}>
            {all ? 'Show fewer' : `Show all ${list.length}`}
          </button>
        ) : null}
      </section>
      {Object.keys(c.stats.tasks).length ? (
        <section>
          <h2>Background tasks</h2>
          <Rows rows={Object.entries(c.stats.tasks).map(([k, t]) => [plain(k), t.lastError ? `Failed ${ago(t.lastRunAt)}: ${t.lastError}` : t.lastOkAt ? `Fine, ${ago(t.lastOkAt)}` : 'Not run yet'])} />
        </section>
      ) : null}
    </div>
  );
}

function SourcesTab({ c }: { c: Campaign }) {
  const overrides = Object.entries(c.config.sources);
  return (
    <div>
      <p className="t-fine" style={{ marginTop: 0 }}>
        This campaign uses every source switched on in <a href="#/settings?sub=sources">Settings, Sources</a>
        {overrides.length ? ', with these changes.' : '.'}
      </p>
      {overrides.length ? <Rows rows={overrides.map(([k, on]) => [plain(k), on ? 'On for this campaign' : 'Off for this campaign'])} /> : null}
      <p className="t-fine">Change them under Settings in this campaign.</p>
    </div>
  );
}

/** "Lead emails today 3 of 10" in the campaign's summary, while leads are on. */
function LeadsToday({ perDay }: { perDay: number }) {
  const day = useLeadsDay();
  return (
    <div>
      Lead emails today
      <b className="t-fig">
        {day.data?.sentToday ?? 0}
        <small>of {perDay}</small>
      </b>
    </div>
  );
}

function Detail({ id, tab }: { id: string; tab: CampTab }) {
  const toast = useToast();
  const qc = useQueryClient();
  const action = useAction();
  const { data: c, error } = useQuery({ queryKey: ['campaigns', id], queryFn: () => api<Campaign>(`/api/campaigns/${id}`), refetchInterval: 20_000 });
  const remove = useMutation({
    mutationFn: () => del(`/api/campaigns/${id}`),
    onSuccess: () => (toast.success('Campaign deleted.'), qc.invalidateQueries({ queryKey: ['campaigns'] }), go('campaigns')),
    onError: toast.error,
  });
  if (error) return <p className="t-calm">This campaign no longer exists.</p>;
  if (!c) return <div className="skeleton" style={{ height: 400 }} />;
  const st = c.stats;
  const picked = PICKED.reduce((n, s) => n + (st.counts[s] ?? 0), 0);
  const on = stateLine(c).on;
  return (
    <>
      <a className="t-camp-back" href="#/campaigns?list=1">
        All campaigns
      </a>
      <header className="t-camp-head">
        <div>
          <h1>{c.name}</h1>
          <p data-testid="campaign-state" className={on ? 'on' : 'off'}>
            <i className={`t-sq ${on ? '' : 'off'}`} aria-hidden="true" />
            {headline(c)}
          </p>
        </div>
        <div className="t-ask-actions">
          {c.status === 'active' || c.status === 'paused' ? (
            <Btn variant="quiet" onClick={() => confirm(`End ${c.name}? It stops for good and sends the final report.`) && action.mutate({ id: c.id, action: 'end' })}>
              End
            </Btn>
          ) : null}
          {c.status !== 'active' ? (
            <Btn variant="quiet" busy={remove.isPending} onClick={() => confirm(`Delete ${c.name}? Its jobs stay in Applications.`) && remove.mutate()}>
              Delete
            </Btn>
          ) : null}
          {c.status === 'draft' ? (
            <Btn variant="primary" busy={action.isPending} onClick={() => action.mutate({ id: c.id, action: 'start' })}>
              Start
            </Btn>
          ) : c.status === 'active' ? (
            <Btn busy={action.isPending} onClick={() => action.mutate({ id: c.id, action: 'pause' })} data-testid="campaign-pause">
              Pause
            </Btn>
          ) : c.status === 'paused' ? (
            <Btn variant="primary" busy={action.isPending} onClick={() => action.mutate({ id: c.id, action: 'resume' })} data-testid="campaign-resume">
              Resume
            </Btn>
          ) : null}
        </div>
      </header>
      <LinkTabs
        label="Campaign"
        current={tab}
        items={[
          { id: 'settings', label: 'Settings', href: tabHref(c.id, 'settings') },
          { id: 'reports', label: 'Reports', href: tabHref(c.id, 'reports') },
          { id: 'sources', label: 'Sources', href: tabHref(c.id, 'sources'), count: Object.keys(c.config.sources).length || null },
        ]}
      />
      <div className="t-camp-sum">
        <div>
          Sent
          <b className="t-fig">
            {(st.counts.submitted ?? 0).toLocaleString()}
            <small>{st.today.submitted} today</small>
          </b>
        </div>
        <div>
          Today
          <b className="t-fig">
            {st.today.done}
            <small>of {st.today.cap}</small>
          </b>
        </div>
        {leadsOf(c).enabled ? (
          <LeadsToday perDay={leadsOf(c).perDay} />
        ) : (
          <div>
            Picked, not sent
            <b className="t-fig">
              {picked}
              <small>{st.counts.needs_you ? `${st.counts.needs_you} need you` : 'none need you'}</small>
            </b>
          </div>
        )}
        <div>
          Budget
          <b className="t-fig">
            {usd(st.spend.campaignUsd)}
            <small>{st.spend.budgetUsd ? `of ${usd(st.spend.budgetUsd)}` : 'no limit'}</small>
          </b>
        </div>
      </div>
      {tab === 'reports' ? <ReportsTab c={c} /> : tab === 'sources' ? <SourcesTab c={c} /> : <SettingsTab key={c.id} c={c} />}
    </>
  );
}

/* ── The page ───────────────────────────────────────────────────────── */

export default function Campaigns() {
  const [, params] = useRoute();
  const { data, isError, refetch } = useCampaigns();
  const list = data?.campaigns ?? [];
  const isNew = params.get('new') === '1';
  // On a desk the first campaign opens by itself; ?list=1 (the phone's back link) shows the list alone.
  const asked = params.get('id');
  const listOnly = params.get('list') === '1';
  const id = asked ?? (listOnly || isNew ? null : (list.find((c) => c.status === 'active') ?? list[0])?.id ?? null);
  const tab = (['reports', 'sources'].includes(params.get('tab') ?? '') ? params.get('tab') : 'settings') as CampTab;
  const running = list.filter((c) => c.status === 'active').length;
  const paused = list.filter((c) => c.status === 'paused').length;

  return (
    <div className={`t-camps ${asked || isNew ? 'open' : ''} ${listOnly ? 'listing' : ''}`}>
      <div className="t-camp-list">
        <header className="t-camp-listhead">
          <div>
            <h1>Campaigns</h1>
            <p>{list.length ? [running && `${running} running`, paused && `${paused} paused`].filter(Boolean).join(', ') || `${list.length} not running` : 'None yet'}</p>
          </div>
          <a className="btn sm" href="#/campaigns?new=1">
            New campaign
          </a>
        </header>
        {isError ? (
          <p className="t-calm t-camp-pad">
            Campaigns could not be loaded.{' '}
            <button type="button" className="t-textbtn" onClick={() => refetch()}>
              Try again
            </button>
          </p>
        ) : !data ? (
          <div className="skeleton" style={{ height: 240, margin: '22px 24px 0 0' }} />
        ) : (
          <ul className="t-camp-items">
            {list.map((c) => {
              const s = stateLine(c);
              const share = c.stats.spend.budgetUsd ? Math.min(1, c.stats.spend.campaignUsd / c.stats.spend.budgetUsd) : 0;
              return (
                <li key={c.id} aria-current={c.id === id && !isNew ? 'true' : undefined}>
                  <a href={`#/campaigns?id=${encodeURIComponent(c.id)}`}>{c.name}</a>
                  <div className={`t-camp-state ${s.on ? '' : 'off'}`}>
                    <i className={`t-sq ${s.on ? '' : 'off'}`} aria-hidden="true" />
                    {s.text}
                  </div>
                  <dl>
                    <div>
                      <dt>Sent today</dt>
                      <dd className="t-fig">
                        {c.stats.today.submitted} <span>of {c.config.dailyCap}</span>
                      </dd>
                    </div>
                    <div>
                      <dt>Budget</dt>
                      <dd className="t-fig">
                        {usd(c.stats.spend.campaignUsd)} {c.stats.spend.budgetUsd ? <span>of {usd(c.stats.spend.budgetUsd)}</span> : null}
                      </dd>
                      {c.stats.spend.budgetUsd ? (
                        <div className="t-meter" role="img" aria-label={`${Math.round(share * 100)}% of the budget used`}>
                          <i style={{ width: `${share * 100}%` }} />
                        </div>
                      ) : null}
                    </div>
                  </dl>
                </li>
              );
            })}
          </ul>
        )}
        {data && !list.length ? <p className="t-calm t-camp-pad">A campaign finds jobs, scores them and applies for you, between dates and hours you choose. Start one to begin.</p> : null}
        <p className="t-fine t-camp-pad">A campaign pauses itself when its budget or daily limit is reached.</p>
      </div>
      <div className="t-camp-detail">
        {isNew ? (
          <>
            <a className="t-camp-back" href="#/campaigns?list=1">
              All campaigns
            </a>
            <header className="t-camp-head">
              <div>
                <h1>New campaign</h1>
                <p>Filled in from your profile. Every field can change later.</p>
              </div>
            </header>
            <CampaignEditor onDone={(c) => go(`campaigns?id=${c.id}`)} onCancel={() => setParam('new', null)} />
          </>
        ) : id ? (
          <Detail key={id} id={id} tab={tab} />
        ) : data && !list.length ? (
          <div className="t-camp-empty">
            <h1>No campaigns yet</h1>
            <p className="t-calm">Start one and it runs on its own: it rehearses for the first days, then applies within your limits.</p>
            <a className="btn primary" href="#/campaigns?new=1" style={{ marginTop: 16 }}>
              Start a campaign
            </a>
          </div>
        ) : null}
      </div>
    </div>
  );
}

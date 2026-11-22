import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Play } from 'lucide-react';
import { api, post, put, CATEGORY_LABEL, type AutopilotStatus, type Campaign, type CampaignConfig, type Category, type StretchLevel } from '../api';
import { Btn, Field, ListInput, Switch, useToast } from '../ui';
import { ScreenHint } from '../kit';
import { APP_NAME } from '../brand';

export interface CampaignList {
  campaigns: Campaign[];
  status: AutopilotStatus;
}

export function useCampaigns() {
  return useQuery({ queryKey: ['campaigns'], queryFn: () => api<CampaignList>('/api/campaigns'), refetchInterval: 20_000 });
}

const STRETCH: { id: StretchLevel; label: string; line: string }[] = [
  { id: 'conservative', label: 'Conservative', line: 'Apply when you meet nearly everything. One unmet important requirement is allowed.' },
  { id: 'balanced', label: 'Balanced', line: 'Up to three unmet important requirements. Nice-to-haves barely count.' },
  { id: 'aggressive', label: 'Aggressive', line: 'Cast wide on inflated entry-level lists. Up to five unmet important requirements.' },
];

// ── Editor ───────────────────────────────────────────────────────────

const CATS = Object.keys(CATEGORY_LABEL) as Category[];

const toDateInput = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const fromDateInput = (v: string, end: boolean) => new Date(`${v}T${end ? '23:59:00' : '00:00:00'}`).toISOString();

function zones(): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  } catch {
    return [];
  }
}

interface SourcesLite {
  connectors: { id: string; label: string; enabled: boolean }[];
}

function SourceOverrides({ value, onChange }: { value: Record<string, boolean>; onChange: (v: Record<string, boolean>) => void }) {
  const [open, setOpen] = useState(false);
  const { data } = useQuery({ queryKey: ['sources'], queryFn: () => api<SourcesLite>('/api/sources'), enabled: open });
  const n = Object.keys(value).length;
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="row">
        <span style={{ fontSize: 'var(--t-sm)' }}>{n ? `${n} source${n === 1 ? '' : 's'} set differently from Sources.` : 'Uses the sources switched on in Sources.'}</span>
        <span className="spacer" />
        <Btn size="sm" variant="ghost" type="button" onClick={() => setOpen(!open)}>
          {open ? 'Hide' : 'Choose sources'}
        </Btn>
      </div>
      {open ? (
        data ? (
          <div className="list" style={{ background: 'var(--bg)', maxHeight: 340, overflow: 'auto' }}>
            {data.connectors.map((c) => {
              const v = value[c.id];
              return (
                <div key={c.id} className="list-row static" style={{ padding: '8px var(--s-4)' }}>
                  <span style={{ fontSize: 'var(--t-sm)' }}>{c.label}</span>
                  <select
                    className="select"
                    style={{ minHeight: 30, padding: '2px 8px', fontSize: 'var(--t-xs)', width: 'auto' }}
                    value={v === undefined ? 'default' : v ? 'on' : 'off'}
                    aria-label={`${c.label} for this campaign`}
                    onChange={(e) => {
                      const next = { ...value };
                      if (e.target.value === 'default') delete next[c.id];
                      else next[c.id] = e.target.value === 'on';
                      onChange(next);
                    }}
                  >
                    <option value="default">As in Sources ({c.enabled ? 'on' : 'off'})</option>
                    <option value="on">On</option>
                    <option value="off">Off</option>
                  </select>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="skeleton" style={{ height: 120 }} />
        )
      ) : null}
    </div>
  );
}

export function CampaignEditor({ campaign, onDone, onCancel, startLabel = 'Save and start' }: { campaign?: Campaign; onDone: (c: Campaign) => void; onCancel?: () => void; startLabel?: string }) {
  const toast = useToast();
  const qc = useQueryClient();
  const defaults = useQuery({ queryKey: ['campaigns', 'defaults'], queryFn: () => api<{ name: string; config: CampaignConfig }>('/api/campaigns/defaults'), enabled: !campaign });
  const [name, setName] = useState(campaign?.name ?? '');
  const [cfg, setCfg] = useState<CampaignConfig | null>(campaign?.config ?? null);
  useEffect(() => {
    if (!cfg && defaults.data) {
      setCfg({ ...defaults.data.config, followUpDays: defaults.data.config.followUpDays ?? 7, onUnknownQuestion: defaults.data.config.onUnknownQuestion ?? 'skip', maxAgeDays: defaults.data.config.maxAgeDays ?? 14, scoutEveryHours: defaults.data.config.scoutEveryHours ?? 3, writingMode: defaults.data.config.writingMode ?? 'volume' });
      if (!name) setName(defaults.data.name);
    }
  }, [defaults.data, cfg, name]);
  const tzList = useMemo(zones, []);

  const save = useMutation({
    mutationFn: async (start: boolean) => {
      if (campaign) {
        const c = await put<Campaign>(`/api/campaigns/${campaign.id}`, { name, config: cfg });
        return start && (c.status === 'draft' || c.status === 'paused') ? post<Campaign>(`/api/campaigns/${c.id}/${c.status === 'draft' ? 'start' : 'resume'}`) : c;
      }
      return post<Campaign>('/api/campaigns', { name, config: cfg, start });
    },
    onSuccess: (c, start) => {
      qc.invalidateQueries();
      toast.success(start ? `${c.name} has started${c.stats.dryRun.active ? ' in rehearsal' : ''}.` : `${c.name} is saved.`);
      onDone(c);
    },
    onError: toast.error,
  });

  if (!cfg) return <div className="skeleton" style={{ height: 480 }} />;
  const set = <K extends keyof CampaignConfig>(k: K, v: CampaignConfig[K]) => setCfg({ ...cfg, [k]: v });
  const problems = [
    !name.trim() && 'Give the campaign a name.',
    Date.parse(cfg.endsAt) <= Date.parse(cfg.startsAt) && 'The end date must come after the start date.',
    cfg.pacingMinutes.min > cfg.pacingMinutes.max && 'The shortest gap between applications is longer than the longest.',
    !cfg.channels.email && !cfg.channels.forms && 'Switch on at least one way to apply.',
  ].filter(Boolean) as string[];
  const ended = campaign?.status === 'ended';

  return (
    <form
      className="stack"
      style={{ gap: 'var(--s-4)' }}
      onSubmit={(e) => {
        e.preventDefault();
        if (!problems.length) save.mutate(false);
      }}
    >
      <section className="card card-pad">
        <h2 className="section-title" style={{ marginBottom: 'var(--s-4)' }}>
          The campaign
        </h2>
        <div className="form-grid">
          <Field label="Name" full>
            <input className="input" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="e.g. Backend roles, November" data-testid="campaign-name" />
          </Field>
          <Field label="Starts">
            <input className="input" type="date" value={toDateInput(cfg.startsAt)} onChange={(e) => e.target.value && set('startsAt', fromDateInput(e.target.value, false))} />
          </Field>
          <Field label="Ends" help="It stops by itself on this day and sends a final digest.">
            <input className="input" type="date" value={toDateInput(cfg.endsAt)} onChange={(e) => e.target.value && set('endsAt', fromDateInput(e.target.value, true))} />
          </Field>
        </div>
      </section>

      <section className="card card-pad">
        <h2 className="section-title" style={{ marginBottom: 'var(--s-2)' }}>
          What to look for
        </h2>
        <p className="muted" style={{ fontSize: 'var(--t-sm)', marginBottom: 'var(--s-4)' }}>
          Change these any time, even while the campaign runs. Jobs already found are sorted again, and anything written that no longer fits is not sent.
        </p>
        <div className="stack" style={{ gap: 'var(--s-4)' }}>
          <Field label="Roles" help="Job titles to search for. Leave empty to take every role in the categories below.">
            <ListInput value={cfg.roles} onChange={(v) => set('roles', v)} placeholder="e.g. Backend Engineer, Junior Developer" />
          </Field>
          <Field label="Categories">
            <div className="chips">
              {CATS.map((c) => {
                const on = cfg.categories.includes(c);
                return (
                  <button key={c} type="button" className="chip" aria-pressed={on} onClick={() => set('categories', on ? cfg.categories.filter((x) => x !== c) : [...cfg.categories, c])}>
                    {CATEGORY_LABEL[c]}
                  </button>
                );
              })}
            </div>
          </Field>
          <Field label="Locations">
            <ListInput value={cfg.locations} onChange={(v) => set('locations', v)} placeholder="Remote, Karachi, Berlin…" />
          </Field>
          <div className="toggle-row" style={{ paddingTop: 0 }}>
            <div>
              <strong>Remote only</strong>
              <div className="muted" style={{ fontSize: 'var(--t-xs)' }}>
                Skip anything that needs you in an office.
              </div>
            </div>
            <Switch label="Remote only" checked={cfg.remoteOnly} onChange={(v) => set('remoteOnly', v)} />
          </div>
          <Field label="Ignore postings older than (days)" help="Fresh postings (the first 48 hours) go to the front of the queue anyway.">
            <input className="input" type="number" min={1} max={60} value={cfg.maxAgeDays} onChange={(e) => set('maxAgeDays', Number(e.target.value))} style={{ maxWidth: 160 }} />
          </Field>
        </div>
      </section>

      <section className="card card-pad">
        <h2 className="section-title" style={{ marginBottom: 'var(--s-2)' }}>
          How far to stretch
        </h2>
        <p className="muted" style={{ fontSize: 'var(--t-sm)', marginBottom: 'var(--s-4)' }}>
          Entry-level postings list far more than the job needs. {APP_NAME} applies anyway when your real experience makes a strong case, and never claims what you don't have. Hard blockers (a licence, clearance, citizenship, a degree required by law) always rule a role out.
        </p>
        <div className="choice-grid" role="radiogroup" aria-label="Stretch level">
          {STRETCH.map((s) => (
            <button key={s.id} type="button" role="radio" aria-checked={cfg.stretchLevel === s.id} className="choice" onClick={() => set('stretchLevel', s.id)}>
              <strong>{s.label}</strong>
              <span>{s.line}</span>
            </button>
          ))}
        </div>
        <div className="form-grid" style={{ marginTop: 'var(--s-4)' }}>
          <Field
            label="Lowest score to apply"
            help={
              <span>
                The chance of passing the screen, 0 to 100. 60 is a sensible start.{' '}
                <ScreenHint />
              </span>
            }
          >
            <input className="input" type="number" min={0} max={100} value={cfg.minScore} onChange={(e) => set('minScore', Number(e.target.value))} />
          </Field>
          <Field label="Writing mode" help="Volume applies in bulk for cents each. Quality spends about $0.60 an application on two drafts and a recruiter critic.">
            <select className="select" value={cfg.writingMode ?? 'volume'} onChange={(e) => set('writingMode', e.target.value as CampaignConfig['writingMode'])}>
              <option value="volume">Volume: one letter, a CV per role, no critic</option>
              <option value="quality">Quality: two drafts, recruiter critic, one revision</option>
            </select>
          </Field>
          <Field
            label="Jobs you apply to by hand"
            help="The best-graded jobs get the best writing and a filled form, and you press Submit yourself. Sites the bot cannot open are kept for you too. Everything below the cut-off applies itself."
          >
            <select className="select" value={cfg.byHandFrom ?? 'off'} onChange={(e) => set('byHandFrom', e.target.value as CampaignConfig['byHandFrom'])} data-testid="by-hand-from">
              <option value="S">S grade only (88 and up)</option>
              <option value="A">A and S (78 and up)</option>
              <option value="B">B and up (65 and up)</option>
              <option value="off">None: every job applies itself</option>
            </select>
          </Field>
          {(cfg.byHandFrom ?? 'off') !== 'off' ? (
            <Field label="Hours to do a by-hand job" help="After this, a job whose form the bot can reach applies itself; any other is set aside. 0 waits for you however long it takes.">
              <input className="input" type="number" min={0} max={336} value={cfg.byHandHours ?? 48} onChange={(e) => set('byHandHours', Math.max(0, Math.min(336, Math.round(Number(e.target.value) || 0))))} />
            </Field>
          ) : null}
          <Field label="If a form asks something you haven't answered">
            <select className="select" value={cfg.onUnknownQuestion} onChange={(e) => set('onUnknownQuestion', e.target.value as CampaignConfig['onUnknownQuestion'])}>
              <option value="skip">Skip the job and ask me (it comes back once I answer)</option>
              <option value="needs_you">Keep the job open for me to finish</option>
            </select>
          </Field>
        </div>
      </section>

      <section className="card card-pad">
        <h2 className="section-title" style={{ marginBottom: 'var(--s-4)' }}>
          Pace
        </h2>
        <div className="form-grid">
          <Field label="Applications a day, at most">
            <input className="input" type="number" min={0} max={200} value={cfg.dailyCap} onChange={(e) => set('dailyCap', Number(e.target.value))} data-testid="campaign-cap" />
          </Field>
          <Field label="Wait before applying to the same company again (days)">
            <input className="input" type="number" min={0} max={365} value={cfg.companyCooldownDays} onChange={(e) => set('companyCooldownDays', Number(e.target.value))} />
          </Field>
          <Field label="Active from">
            <input className="input" type="time" value={cfg.activeHours.start} onChange={(e) => set('activeHours', { ...cfg.activeHours, start: e.target.value })} />
          </Field>
          <Field label="Until">
            <input className="input" type="time" value={cfg.activeHours.end} onChange={(e) => set('activeHours', { ...cfg.activeHours, end: e.target.value })} />
          </Field>
          <Field label="Time zone" full>
            <input className="input" list="tz-list" value={cfg.activeHours.tz} onChange={(e) => set('activeHours', { ...cfg.activeHours, tz: e.target.value })} />
            <datalist id="tz-list">
              {tzList.map((z) => (
                <option key={z} value={z} />
              ))}
            </datalist>
          </Field>
          <Field label="Gap between applications, shortest (minutes)" help="A random wait in this range keeps the pace human.">
            <input className="input" type="number" min={0} value={cfg.pacingMinutes.min} onChange={(e) => set('pacingMinutes', { ...cfg.pacingMinutes, min: Number(e.target.value) })} />
          </Field>
          <Field label="Longest (minutes)">
            <input className="input" type="number" min={0} value={cfg.pacingMinutes.max} onChange={(e) => set('pacingMinutes', { ...cfg.pacingMinutes, max: Number(e.target.value) })} />
          </Field>
          <Field label="Look for new postings every (hours)">
            <input className="input" type="number" min={1} max={24} value={cfg.scoutEveryHours} onChange={(e) => set('scoutEveryHours', Number(e.target.value))} />
          </Field>
          <Field label="Follow up after (days)" help="One polite note when a hiring contact is known. 0 turns it off.">
            <input className="input" type="number" min={0} max={60} value={cfg.followUpDays} onChange={(e) => set('followUpDays', Number(e.target.value))} />
          </Field>
        </div>
      </section>

      <section className="card card-pad">
        <h2 className="section-title" style={{ marginBottom: 'var(--s-4)' }}>
          Safety
        </h2>
        <div className="form-grid">
          <Field label="Rehearse for (days)" help="It fills and checks every form without sending, then goes live by itself.">
            <input className="input" type="number" min={0} max={60} value={cfg.dryRunDays} onChange={(e) => set('dryRunDays', Number(e.target.value))} data-testid="campaign-dryrun" />
          </Field>
          <Field label="AI budget for this campaign (USD)" help="It pauses when this is spent. 0 means no campaign limit; the monthly budget in Settings still applies.">
            <input className="input" type="number" min={0} step={1} value={cfg.budgetUsd} onChange={(e) => set('budgetUsd', Number(e.target.value))} />
          </Field>
        </div>
        <div style={{ marginTop: 'var(--s-3)' }}>
          <div className="toggle-row">
            <div>
              <strong>Apply on the employer's own form</strong>
              <div className="muted" style={{ fontSize: 'var(--t-xs)' }}>
                Greenhouse, Lever, Workday and the rest. Checked field by field before it's sent.
              </div>
            </div>
            <Switch label="Forms" checked={cfg.channels.forms} onChange={(v) => set('channels', { ...cfg.channels, forms: v })} />
          </div>
          <div className="toggle-row">
            <div>
              <strong>Apply by email when the posting asks for it</strong>
            </div>
            <Switch label="Email" checked={cfg.channels.email} onChange={(v) => set('channels', { ...cfg.channels, email: v })} />
          </div>
          <div className="toggle-row">
            <div>
              <strong>Let the browser agent learn new forms</strong>
              <div className="muted" style={{ fontSize: 'var(--t-xs)' }}>
                For forms with no recipe yet. It never presses submit itself.
              </div>
            </div>
            <Switch label="Browser agent" checked={cfg.channels.agent} onChange={(v) => set('channels', { ...cfg.channels, agent: v })} />
          </div>
        </div>
      </section>

      <section className="card card-pad">
        <h2 className="section-title" style={{ marginBottom: 'var(--s-3)' }}>
          Sources
        </h2>
        <SourceOverrides value={cfg.sources} onChange={(v) => set('sources', v)} />
      </section>

      {problems.length ? (
        <div className="callout crimson" role="alert">
          <div>
            {problems.map((p) => (
              <div key={p}>{p}</div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="row wrap">
        {onCancel ? (
          <Btn variant="ghost" type="button" onClick={onCancel}>
            Cancel
          </Btn>
        ) : null}
        <span className="spacer" />
        <Btn type="submit" busy={save.isPending && save.variables === false} disabled={!!problems.length || ended} data-testid="campaign-save">
          {campaign ? 'Save changes' : 'Save as draft'}
        </Btn>
        {campaign?.status === 'active' || ended ? null : (
          <Btn variant="primary" type="button" busy={save.isPending && save.variables === true} disabled={!!problems.length} onClick={() => save.mutate(true)} data-testid="campaign-start">
            <Play /> {startLabel}
          </Btn>
        )}
      </div>
    </form>
  );
}

// ── Detail ───────────────────────────────────────────────────────────

export const STEP_LABEL: Record<string, string> = {
  claim: 'Claimed the job',
  write: 'Writer',
  route: 'Chose how to apply',
  fill: 'Filled the form',
  submit_intent: 'About to send',
  submit_done: 'Sent',
  outcome: 'Form result',
  submitted: 'Sent',
  rehearsed: 'Rehearsed',
  skip: 'Skipped',
  requeue: 'Back in the queue',
  release: 'Released the job',
  recover: 'Recovered after a restart',
};

import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, post, put, type CareerOpsState, type DeepReview } from '../api';
import { useShell } from '../App';
import { stamp } from '../kit';
import { Btn, Switch, useToast } from '../ui';
import { Rows, Tag } from './components';

/*
 * Works with career-ops (Part C). career-ops (github.com/career-ops-hq/career-ops) is a separate MIT project the owner
 * installs; this app reads its files and starts the owner's own command-line tool. Its output is always labelled
 * "by career-ops" and its score is shown beside this app's, never in place of it. server/careerops.
 */

export const useCareerOpsOn = () => !!useShell().data?.integrations?.careerOps;

function useCareerOps() {
  return useQuery({ queryKey: ['careerops'], queryFn: () => api<CareerOpsState>('/api/careerops'), refetchInterval: (q) => (q.state.data?.run.running ? 10_000 : false) });
}

function CopyLine({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <Btn
      size="sm"
      variant="quiet"
      aria-label={`Copy ${label}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1600);
        } catch {
          /* the text is on screen to select */
        }
      }}
    >
      {done ? 'Copied' : 'Copy'}
    </Btn>
  );
}

/** Settings, Integrations. */
export function CareerOpsSettingsCard() {
  const toast = useToast();
  const qc = useQueryClient();
  const { data, isError, refetch } = useCareerOps();
  const [folder, setFolder] = useState('');
  const [dataFolder, setDataFolder] = useState('');
  const [cli, setCli] = useState('claude');
  const [daily, setDaily] = useState(5);
  useEffect(() => {
    if (!data) return;
    setFolder(data.settings.folder);
    setDataFolder(data.settings.dataFolder);
    setCli(data.settings.cli);
    setDaily(data.settings.dailyReviews);
  }, [data?.settings.folder, data?.settings.dataFolder, data?.settings.cli, data?.settings.dailyReviews]);
  const refresh = () => {
    for (const k of ['careerops', 'shell', 'applications']) qc.invalidateQueries({ queryKey: [k] });
  };
  const save = useMutation({ mutationFn: (patch: Record<string, unknown>) => put<CareerOpsState>('/api/careerops', patch), onSuccess: (s) => (qc.setQueryData(['careerops'], s), refresh()), onError: toast.error });
  const companies = useMutation({
    mutationFn: () => post<{ added: number; skipped: number; disabled: number; total: number }>('/api/careerops/companies'),
    onSuccess: (r) => toast.success(`${r.added} compan${r.added === 1 ? 'y' : 'ies'} added to your list; ${r.skipped} already there${r.disabled ? `, ${r.disabled} switched off in career-ops` : ''}.`),
    onError: toast.error,
  });
  const reviews = useMutation({ mutationFn: () => post<{ message: string }>('/api/careerops/reviews', {}), onSuccess: (r) => (toast.success(r.message), refresh()), onError: toast.error });
  const exportList = useMutation({
    mutationFn: () => post<{ path: string; jobs: number }>('/api/careerops/export'),
    onSuccess: (r) => toast.success(`${r.jobs} job${r.jobs === 1 ? '' : 's'} written to career-ops's data/pipeline.tally.md.`),
    onError: toast.error,
  });
  const read = useMutation({
    mutationFn: () => post<{ matched: number; unmatched: number; read: number }>('/api/careerops/import'),
    onSuccess: (r) => (toast.success(`${r.read} report${r.read === 1 ? '' : 's'} read, ${r.matched} matched to your jobs.`), refresh()),
    onError: toast.error,
  });

  if (isError)
    return (
      <p className="t-calm">
        The career-ops settings could not be loaded.{' '}
        <button type="button" className="t-textbtn" onClick={() => refetch()}>
          Try again
        </button>
      </p>
    );
  if (!data) return <div className="skeleton" style={{ height: 240 }} />;
  const s = data.settings;
  const c = data.check;
  // The owner's own terminal: PowerShell on Windows, a POSIX shell elsewhere.
  const windows = /Windows/i.test(navigator.userAgent);
  const dir = s.folder || 'path/to/career-ops';
  const command = windows
    ? `cd "${dir}"; $env:CAREER_OPS_PIPELINE = 'data/pipeline.tally.md'; ${s.cli || 'claude'}`
    : `cd "${dir}" && CAREER_OPS_PIPELINE=data/pipeline.tally.md ${s.cli || 'claude'}`;

  return (
    <section className="t-form-sec">
      <header>
        <h2>career-ops</h2>
      </header>
      <div className="t-co">
        <p className="t-fine" style={{ marginTop: 0 }}>
          Works with <a href="https://github.com/career-ops-hq/career-ops" target="_blank" rel="noopener noreferrer">career-ops</a>, a separate open-source project you install yourself. Its scanner's finds become one more source here,
          and it can give your by-hand jobs a deep review. This app still scores every job and writes every CV and letter. Nothing leaves this computer.
        </p>
        <div className="toggle-row">
          <span>Use career-ops</span>
          <Switch label="Use career-ops" checked={s.enabled} onChange={(v) => save.mutate({ enabled: v })} />
        </div>
        <label className="field">
          <span>career-ops folder</span>
          <input className="input" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="The folder with career-ops's package.json" />
        </label>
        <label className="field">
          <span>Data folder, if career-ops keeps its data elsewhere</span>
          <input className="input" value={dataFolder} onChange={(e) => setDataFolder(e.target.value)} placeholder="Leave empty to work it out" />
        </label>
        <div className="t-co-row">
          <label className="field">
            <span>Command that runs it</span>
            <input className="input" value={cli} onChange={(e) => setCli(e.target.value)} />
          </label>
          <label className="field">
            <span>Reviews a day, at most</span>
            <input className="input" type="number" min={0} max={100} value={daily} onChange={(e) => setDaily(Number(e.target.value))} />
          </label>
        </div>
        <div className="t-ask-actions">
          <Btn busy={save.isPending} onClick={() => save.mutate({ folder: folder.trim(), dataFolder: dataFolder.trim(), cli: cli.trim() || 'claude', dailyReviews: Math.max(0, Math.min(100, Math.round(daily) || 0)) })}>
            Save and check
          </Btn>
        </div>

        {c ? (
          <div className="t-co-check">
            <h3>Check</h3>
            <Rows
              rows={[
                ['Install', c.version ? `career-ops ${c.version}${c.version !== c.testedWith ? ` (tested with ${c.testedWith})` : ''}` : 'Not found'],
                ['Inbox', c.inbox ? `${c.inbox.pending} link${c.inbox.pending === 1 ? '' : 's'} waiting` : 'None yet'],
                ['Companies', c.portals ? `${c.portals.companies} tracked` : 'No portals.yml yet'],
                ['Reports', String(c.reports)],
                ['Command', c.cli.found ? `${c.cli.name}, found` : `${c.cli.name}, not found`],
              ]}
            />
            {c.problems.length ? (
              <ul className="t-plain">
                {c.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            ) : null}
            {s.enabled && c.ok ? (
              <>
                <div className="t-ask-actions" style={{ marginTop: 12 }}>
                  <Btn size="sm" disabled={!c.portals} busy={companies.isPending} onClick={() => companies.mutate()}>
                    Add its companies to my list
                  </Btn>
                  <Btn size="sm" busy={read.isPending} onClick={() => read.mutate()}>
                    Read its reports now
                  </Btn>
                </div>
                <h3>Deep reviews</h3>
                <p className="t-fine">
                  {data.plan.jobs.length
                    ? `Ready to send: ${data.plan.estimate}. ${data.plan.usedToday} of ${data.plan.dailyLimit} used today.`
                    : data.plan.waiting
                      ? `Today's ${data.plan.dailyLimit} reviews are used; ${data.plan.waiting} wait for tomorrow.`
                      : 'Every by-hand job has its review.'}
                </p>
                {data.run.running ? (
                  <p className="t-fine">
                    <Tag>Running</Tag> Started {stamp(data.run.startedAt!)} for {data.run.jobs} job{data.run.jobs === 1 ? '' : 's'}.
                  </p>
                ) : data.run.finishedAt ? (
                  <p className="t-fine">
                    Last run finished {stamp(data.run.finishedAt)}
                    {data.run.exitCode === 0 ? '.' : ` with an error (code ${data.run.exitCode}). ${data.run.output.trim().split('\n').slice(-2).join(' ').slice(0, 300)}`}
                  </p>
                ) : null}
                <div className="t-ask-actions">
                  <Btn size="sm" variant="primary" disabled={!data.plan.jobs.length || data.run.running || !c.cli.found} busy={reviews.isPending} onClick={() => reviews.mutate()}>
                    Start {data.plan.jobs.length || ''} review{data.plan.jobs.length === 1 ? '' : 's'}
                  </Btn>
                </div>
                <h3>Or run it yourself</h3>
                <p className="t-fine">
                  Write the list, open career-ops in your terminal with this command, and ask it to evaluate the links in its inbox without writing a CV. Then press "Read its reports now".
                </p>
                <p className="t-fine">
                  <code className="t-code">{command}</code> <CopyLine text={command} label="the command" />
                </p>
                <div className="t-ask-actions">
                  <Btn size="sm" busy={exportList.isPending} disabled={!data.plan.jobs.length && !data.plan.waiting} onClick={() => exportList.mutate()}>
                    Write the list
                  </Btn>
                </div>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

/** The job panel's Deep review tab. */
export function DeepReviewTab({ jobId }: { jobId: string }) {
  const toast = useToast();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ['careerops', 'review', jobId], queryFn: () => api<{ review: DeepReview | null }>(`/api/careerops/reviews/${jobId}`) });
  const ask = useMutation({
    mutationFn: () => post<{ message: string }>('/api/careerops/reviews', { jobIds: [jobId] }),
    onSuccess: (r) => (toast.success(r.message), qc.invalidateQueries({ queryKey: ['careerops'] })),
    onError: toast.error,
  });
  if (isLoading) return <div className="skeleton" style={{ height: 200 }} />;
  const r = data?.review;
  if (!r)
    return (
      <div className="t-deep">
        <p className="t-calm">career-ops has not reviewed this job yet. By-hand jobs are sent when you start reviews in Settings, Integrations; you can send this one now.</p>
        <Btn busy={ask.isPending} onClick={() => ask.mutate()}>
          Ask career-ops to review it
        </Btn>
      </div>
    );
  return (
    <div className="t-deep">
      <div className="t-score">
        <b className="t-fig">{r.score !== null ? r.score.toFixed(1) : 'No score'}</b>
        <span>{r.score !== null ? 'out of 5, by career-ops. Shown beside this app\'s match, never in place of it.' : 'The report had no score this app could read.'}</span>
      </div>
      <Rows
        rows={[
          ['Decision', r.decision ?? ''],
          ['Posting check', r.legitimacy ?? ''],
          ['Kind of role', r.archetype ?? ''],
          ['Reviewed', stamp(r.reviewedAt)],
        ]}
      />
      {r.summary ? (
        <section>
          <h3>Its verdict</h3>
          <p className="t-deep-text">{r.summary}</p>
        </section>
      ) : null}
      {r.contactNote ? (
        <section>
          <div className="t-paste-head">
            <h3>A note to a contact</h3>
            <CopyLine text={r.contactNote} label="the note" />
          </div>
          <p className="t-deep-text">{r.contactNote}</p>
          <p className="t-fine">Drafted by career-ops. Read it before you send it anywhere; nothing is sent for you.</p>
        </section>
      ) : null}
      <p>
        <a className="btn sm" href={`/api/careerops/reviews/${encodeURIComponent(jobId)}/report`} target="_blank" rel="noopener noreferrer">
          Open the full report
        </a>
      </p>
      <p className="t-fine">By career-ops{r.version ? ` ${r.version}` : ''}. Its report lives in your career-ops folder.</p>
    </div>
  );
}

/** Beside an interview reply: practise with career-ops, in the owner's own tool. */
export function PractiseWithCareerOps({ company, role }: { company: string | null; role: string | null }) {
  const on = useCareerOpsOn();
  if (!on) return null;
  const prompt = `Use career-ops to help me practise for an interview${company ? ` with ${company}` : ''}${role ? ` for the ${role} role` : ''}.`;
  return (
    <section>
      <h3>Practise with career-ops</h3>
      <p className="t-fine">
        Open career-ops in your terminal and ask it for interview practice. Copy this to start: <span className="t-dim">"{prompt}"</span> <CopyLine text={prompt} label="the request" />
      </p>
    </section>
  );
}

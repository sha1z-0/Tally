import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, del, maybe, optional, post, put, ApiError, type Application, type FormRun, type JobFile, type MatchView, type TailoredCv, type TimelineEntry, type WriterDetail } from '../api';
import { setParam } from '../App';
import { atsLabel, plain, stamp } from '../kit';
import { Btn, Modal, sourceLabel, useToast } from '../ui';
import { CLASS_LABEL } from '../pages/Inbox';
import { FormSection, entryText } from '../pages/JobTimeline';
import { CvTab } from '../pages/Studio';
import { LinkTabs, Panel, Rows, Seg, Tag } from './components';
import { ApplyTab, LaneSwitch } from './ApplyTab';
import { DeepReviewTab, useCareerOpsOn } from './CareerOps';

/* The detail panel on Applications: Why, Letter and CV, Form, History. Logic moved from JobTimeline, Studio and Dispatch. */

export type PanelTab = 'why' | 'letter' | 'apply' | 'deep' | 'form' | 'history';

const TABS: { id: PanelTab; label: string }[] = [
  { id: 'why', label: 'Why' },
  { id: 'letter', label: 'Letter and CV' },
  { id: 'apply', label: 'Apply' },
  { id: 'deep', label: 'Deep review' },
  { id: 'form', label: 'Form' },
  { id: 'history', label: 'History' },
];

function tabHref(tab: PanelTab) {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [path, query] = raw.split('?');
  const p = new URLSearchParams(query ?? '');
  if (tab === 'why') p.delete('tab');
  else p.set('tab', tab);
  return `#/${path || 'applications'}?${p.toString()}`;
}

function useRefresh() {
  const qc = useQueryClient();
  return () => {
    for (const k of ['applications', 'pipeline', 'today', 'shell', 'writer', 'jobs']) qc.invalidateQueries({ queryKey: [k] });
  };
}

/* ── Why ────────────────────────────────────────────────────────────── */

const MATCH_WORD: Record<string, string> = { met: 'Met', partial: 'Partly', missing: 'Missing' };
const IMPORTANCE: Record<string, string> = { critical: 'Must have', important: 'Expected', nice: 'Nice to have' };

function Why({ file, match }: { file: JobFile; match: MatchView | null | undefined }) {
  const j = file.job;
  const m = match?.match;
  const skip = file.pipeline?.state === 'skipped' || file.pipeline?.state === 'failed' || file.pipeline?.state === 'needs_you' ? file.pipeline.lastError : null;
  const sources = [sourceLabel(j.source), ...(j.sources as { source?: string }[]).map((s) => (typeof s === 'string' ? s : (s?.source ?? ''))).filter(Boolean).map(sourceLabel)].filter((v, i, a) => a.indexOf(v) === i);
  return (
    <div className="t-why">
      {m ? (
        <>
          <div className="t-score">
            <b className="t-fig">{m.screenPassScore}</b>
            <span>
              out of 100. {match!.label}
            </span>
          </div>
          {m.verdict ? <p className="t-verdict">{m.verdict}</p> : null}
        </>
      ) : j.score !== null ? (
        <>
          <div className="t-score">
            <b className="t-fig">{j.score}</b>
            <span>out of 100.</span>
          </div>
          <p className="t-calm" style={{ marginTop: 10 }}>
            No breakdown was kept for this score.
          </p>
        </>
      ) : (
        <p className="t-calm">Not scored yet. It is scored on the next cycle.</p>
      )}
      {skip ? (
        <p className="t-reason">
          <Tag tone={file.pipeline?.state === 'needs_you' ? 'signal' : undefined}>{file.pipeline?.state === 'skipped' ? 'Set aside' : file.pipeline?.state === 'failed' ? 'Failed' : 'Stopped'}</Tag> {skip}
        </p>
      ) : null}
      {match?.requirements.length ? (
        <section>
          <h3>What the posting asks for</h3>
          <ul className="t-reqs">
            {match.requirements.map((r, i) => (
              <li key={i}>
                <span className={`t-req ${r.match}`}>{MATCH_WORD[r.match]}</span>
                <div>
                  {r.text}
                  {r.blocker ? <Tag tone="strong">Blocker</Tag> : null}
                  <small>
                    {IMPORTANCE[r.importance]}
                    {r.evidence === 'inferred' ? ', read between the lines' : ''}
                    {r.proof ? `. ${r.proof}` : ''}
                  </small>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {m && (m.strengths.length || m.gaps.length) ? (
        <section>
          <h3>In short</h3>
          <Rows rows={[['Strengths', m.strengths.join('; ')], ['Gaps', m.gaps.join('; ')]]} />
        </section>
      ) : null}
      <section>
        <h3>The posting</h3>
        <Rows
          rows={[
            ['Found', stamp(j.foundAt)],
            ['Posted', j.postedAt ? stamp(j.postedAt) : 'Not given'],
            ['Where from', sources.join(', ')],
            ['Form', j.ats ? atsLabel(j.ats) : j.applyEmail ? 'Email' : 'Unknown'],
            ['Looks', j.legitimacy ? `${plain(j.legitimacy)}${j.legitimacyReasons.length ? `: ${j.legitimacyReasons.join(', ')}` : ''}` : 'Not checked'],
          ]}
        />
        <a className="t-all" href={j.applyUrl ?? j.url} target="_blank" rel="noopener noreferrer">
          Open the posting
        </a>
      </section>
      {match?.breakdown ? (
        <section>
          <h3>How the score was made</h3>
          <Rows
            rows={[
              ['Requirements', `${Math.round(match.breakdown.requirements)} of 100, counts 55%`],
              ['Fit', `${Math.round(match.breakdown.dimensions)} of 100, counts 30%`],
              ['First pass', `${Math.round(match.breakdown.preRank)} of 100, counts 15%`],
              ['Stretch', match.breakdown.stretch.penalty ? `${plain(match.breakdown.stretch.level)}, minus ${match.breakdown.stretch.penalty}` : plain(match.breakdown.stretch.level)],
              ['Adjusted', match.breakdown.adjustments.map((a) => `${a.reason} ${a.points > 0 ? '+' : ''}${a.points}`).join(', ') || 'No'],
              ['Capped', match.breakdown.caps.map((c) => `${c.reason} (at most ${c.cap})`).join(', ') || 'No'],
            ]}
          />
        </section>
      ) : null}
    </div>
  );
}

/* ── Letter and CV ──────────────────────────────────────────────────── */

type Doc = 'letter' | 'cv' | 'message' | 'answers';

function LetterBody({ text }: { text: string }) {
  const paras = text.split(/\n\s*\n/).filter((p) => p.trim());
  return (
    <>
      {paras.map((p, i) => (
        <p key={i}>{p}</p>
      ))}
    </>
  );
}

function Letter({ jobId, appId }: { jobId: string; appId: string }) {
  const toast = useToast();
  const refresh = useRefresh();
  const { data: app } = useQuery({ queryKey: ['applications', appId], queryFn: () => api<Application>(`/api/applications/${appId}`) });
  const writer = useQuery({ queryKey: ['writer', 'app', appId], queryFn: () => maybe<WriterDetail>(`/api/writer/applications/${appId}`) });
  const [doc, setDoc] = useState<Doc>('letter');
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<{ subject: string; coverLetter: string; message: string; cv: TailoredCv } | null>(null);
  const [notes, setNotes] = useState('');
  const [pdfKey, setPdfKey] = useState(0);
  const [confirmIssues, setConfirmIssues] = useState(false);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (app && !editing) setForm({ subject: app.subject, coverLetter: app.coverLetter, message: app.message, cv: app.cv });
  }, [app, editing]);

  const save = useMutation({
    mutationFn: () => put(`/api/applications/${appId}`, { ...form, toEmail: app?.toEmail ?? '', channel: app?.channel }),
    onSuccess: () => (setEditing(false), setPdfKey((k) => k + 1), refresh(), toast.success('Saved.')),
    onError: toast.error,
  });
  const approve = useMutation({
    mutationFn: async (acknowledgeIssues: boolean) => {
      if (editing) await put(`/api/applications/${appId}`, { ...form, toEmail: app?.toEmail ?? '', channel: app?.channel });
      return post(`/api/applications/${appId}/approve`, { acknowledgeIssues });
    },
    onSuccess: () => (setEditing(false), refresh(), toast.success('Approved.')),
    onError: (e) => (e instanceof ApiError && e.code === 'FACT_LOCK' ? setConfirmIssues(true) : toast.error(e)),
  });
  const rewrite = useMutation({
    mutationFn: () => post(`/api/jobs/${jobId}/draft`, { instructions: notes.trim() }),
    onSuccess: () => (setNotes(''), setEditing(false), setPdfKey((k) => k + 1), refresh(), toast.success('Rewritten.')),
    onError: toast.error,
  });
  const discard = useMutation({ mutationFn: () => del(`/api/applications/${appId}`), onSuccess: refresh, onError: toast.error });
  const mark = useMutation({ mutationFn: () => post(`/api/applications/${appId}/mark-applied`), onSuccess: () => (toast.success('Marked as applied.'), refresh()), onError: toast.error });
  const send = useMutation({
    mutationFn: () => post(`/api/applications/${appId}/send`),
    onSuccess: () => (setSending(false), toast.success(`Sent to ${app?.toEmail}.`), refresh()),
    onError: toast.error,
  });

  if (!app || !form) return <div className="skeleton" style={{ height: 320 }} />;
  const high = app.issues.filter((i) => i.severity === 'high');
  const q = writer.data?.writer.quality;
  const open = app.status === 'draft' || app.status === 'approved';
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm({ ...form, [k]: v });

  return (
    <div className="t-letter-tab">
      <div className="t-doc-switch">
        <Seg<Doc>
          size="sm"
          label="Document"
          value={doc}
          onChange={setDoc}
          items={[
            { id: 'letter', label: 'Letter' },
            { id: 'cv', label: 'CV' },
            ...(app.message ? [{ id: 'message' as const, label: 'Message' }] : []),
            ...(app.answers.length ? [{ id: 'answers' as const, label: 'Form answers', count: app.answers.length }] : []),
          ]}
        />
        {open && doc !== 'answers' ? (
          editing ? (
            <span className="t-ask-actions">
              <Btn size="sm" variant="quiet" onClick={() => setEditing(false)}>
                Cancel
              </Btn>
              <Btn size="sm" busy={save.isPending} onClick={() => save.mutate()}>
                Save
              </Btn>
            </span>
          ) : (
            <Btn size="sm" variant="quiet" onClick={() => setEditing(true)}>
              Edit
            </Btn>
          )
        ) : null}
      </div>

      {doc === 'letter' ? (
        editing ? (
          <div className="t-edit">
            <input className="input" value={form.subject} onChange={(e) => set('subject', e.target.value)} aria-label="Subject" />
            <textarea className="textarea" rows={14} value={form.coverLetter} onChange={(e) => set('coverLetter', e.target.value)} aria-label="Cover letter" />
          </div>
        ) : (
          <div className="t-doc">
            {app.subject ? (
              <div className="t-doc-subject">
                Subject <b>{app.subject}</b>
              </div>
            ) : null}
            {app.coverLetter.trim() ? <LetterBody text={app.coverLetter} /> : <p className="t-calm">No letter: the form has no field for one.</p>}
          </div>
        )
      ) : null}
      {doc === 'message' ? (
        editing ? (
          <textarea className="textarea" rows={8} value={form.message} onChange={(e) => set('message', e.target.value)} aria-label="Message" />
        ) : (
          <div className="t-doc">
            <LetterBody text={app.message} />
          </div>
        )
      ) : null}
      {doc === 'cv' ? (
        editing ? (
          <CvTab cv={form.cv} onChange={(cv) => set('cv', cv)} pdfUrl={`/api/applications/${appId}/cv.pdf?v=${pdfKey}`} dirty />
        ) : (
          <div className="t-cv">
            <iframe className="t-pdf" src={`/api/applications/${appId}/cv.pdf?v=${pdfKey}`} title="Tailored CV" />
            <a className="t-all" href={`/api/applications/${appId}/cv.pdf?download=1`}>
              Download the CV
            </a>
          </div>
        )
      ) : null}
      {doc === 'answers' ? (
        <dl className="t-rows">
          {app.answers.map((a, i) => (
            <div key={i}>
              <dt>{a.label}</dt>
              <dd>{a.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      <div className="t-checks">
        <Rows
          rows={[
            ['Fact check', high.length ? <span className="hot">{`${high.length} claim${high.length === 1 ? '' : 's'} your CV does not support: ${high.map((i) => i.claim).join('; ')}`}</span> : app.issues.length ? `Clean, with ${app.issues.length} minor note${app.issues.length === 1 ? '' : 's'}.` : 'Every claim traces back to your CV.'],
            ['Style', q ? (q.lint.pass ? `Passes ${q.lint.checks.length} checks.` : `Fails ${q.lint.checks.filter((c) => !c.pass).map((c) => plain(c.id).toLowerCase()).join(', ')}.`) : null],
            ['Critic', q?.critic ? `${q.critic.score.toFixed(1)} out of 10, needs 5.` : q ? 'Volume mode: no critic.' : null],
            ['Written', writer.data?.writer.strategy ? `${plain(writer.data.writer.strategy)} letter${writer.data.writer.mode ? `, ${writer.data.writer.mode} mode` : ''}.` : null],
            ['Status', plain(app.status)],
          ]}
        />
      </div>

      {open ? (
        <form
          className="t-notes"
          onSubmit={(e) => {
            e.preventDefault();
            if (notes.trim()) rewrite.mutate();
          }}
        >
          <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder='Notes for a rewrite, like "shorter"' aria-label="Notes for a rewrite" />
          <Btn size="sm" type="submit" busy={rewrite.isPending} disabled={!notes.trim()}>
            Rewrite
          </Btn>
        </form>
      ) : null}
      {open ? <p className="t-fine">A rewrite replaces this draft, including your edits.</p> : null}

      <div className="t-final">
        {app.status === 'draft' ? (
          <>
            <Btn variant="quiet" busy={discard.isPending} onClick={() => confirm('Discard this draft?') && discard.mutate()}>
              Discard
            </Btn>
            <Btn variant="primary" busy={approve.isPending} onClick={() => approve.mutate(false)}>
              Approve
            </Btn>
          </>
        ) : app.status === 'approved' ? (
          app.channel === 'email' ? (
            <Btn variant="primary" disabled={!app.toEmail} onClick={() => setSending(true)}>
              {app.toEmail ? `Send to ${app.toEmail}` : 'No address to send to'}
            </Btn>
          ) : (
            <>
              <a className="btn" href={app.job?.url} target="_blank" rel="noopener noreferrer">
                Open the form
              </a>
              <Btn variant="primary" busy={mark.isPending} onClick={() => mark.mutate()}>
                I've applied
              </Btn>
            </>
          )
        ) : app.status === 'sent' ? (
          <p className="t-fine">Sent {stamp(app.sentAt)}.</p>
        ) : null}
      </div>

      {confirmIssues ? (
        <Modal
          title="Claims your CV does not support"
          onClose={() => setConfirmIssues(false)}
          footer={
            <>
              <Btn variant="ghost" onClick={() => setConfirmIssues(false)}>
                Review them
              </Btn>
              <Btn variant="primary" onClick={() => (setConfirmIssues(false), approve.mutate(true))}>
                I've checked, approve
              </Btn>
            </>
          }
        >
          <p style={{ margin: 0 }}>
            The fact check found {high.length} claim{high.length === 1 ? '' : 's'} your CV does not support. Approve only if you have confirmed they are true.
          </p>
        </Modal>
      ) : null}
      {sending ? (
        <Modal
          title="Send this application?"
          onClose={() => setSending(false)}
          footer={
            <>
              <Btn variant="ghost" onClick={() => setSending(false)}>
                Not yet
              </Btn>
              <Btn variant="primary" busy={send.isPending} onClick={() => send.mutate()}>
                Send now
              </Btn>
            </>
          }
        >
          <Rows rows={[['To', app.toEmail ?? ''], ['Subject', app.subject], ['Attached', 'Tailored CV (PDF)']]} />
          <p style={{ margin: 0 }}>It goes out from your connected mailbox and cannot be recalled.</p>
        </Modal>
      ) : null}
    </div>
  );
}

function NothingWritten({ file }: { file: JobFile }) {
  const toast = useToast();
  const refresh = useRefresh();
  const write = useMutation({ mutationFn: () => post(`/api/jobs/${file.job.id}/draft`, {}), onSuccess: () => (toast.success('Written. Read it before approving.'), refresh()), onError: toast.error });
  const inCampaign = !!file.pipeline && !['skipped', 'found', 'filtered', 'scored'].includes(file.pipeline.state);
  return (
    <div>
      <p className="t-calm">{inCampaign ? 'Nothing written yet. The campaign writes it when this job’s turn comes.' : 'Nothing written yet.'}</p>
      {inCampaign ? null : (
        <Btn variant="primary" busy={write.isPending} onClick={() => write.mutate()} style={{ marginTop: 14 }}>
          Write the letter and CV
        </Btn>
      )}
    </div>
  );
}

/* ── Form ───────────────────────────────────────────────────────────── */

function FormTab({ file, timeline }: { file: JobFile; timeline: TimelineEntry[] }) {
  const toast = useToast();
  const refresh = useRefresh();
  const runs = useQuery({ queryKey: ['forms', 'runs', file.job.id], queryFn: () => optional<{ runs: FormRun[] }>(`/api/forms/runs?jobId=${file.job.id}`) });
  const app = file.applications[0];
  const handedBack = !!app && (app.status === 'needs_you' || app.status === 'failed' || file.pipeline?.state === 'needs_you');
  const finish = useMutation({
    mutationFn: () => post(`/api/applications/${app!.id}/finish`),
    onSuccess: () => toast.success('A browser window is open with the form filled in. Submit it there, then mark it applied.'),
    onError: toast.error,
  });
  const mark = useMutation({ mutationFn: () => post(`/api/applications/${app!.id}/mark-applied`), onSuccess: () => (toast.success('Marked as applied.'), refresh()), onError: toast.error });
  const drop = useMutation({ mutationFn: () => del(`/api/applications/${app!.id}`), onSuccess: refresh, onError: toast.error });
  const open = file.questions.filter((q) => q.status === 'open');
  return (
    <div className="t-form-tab">
      {handedBack && app ? (
        <div className="t-handed">
          <p>
            <Tag tone="signal">Needs you</Tag> {app.reason ?? file.pipeline?.lastError ?? 'Needs a person to finish it.'}
          </p>
          <div className="t-ask-actions">
            <Btn variant="quiet" busy={drop.isPending} onClick={() => confirm('Skip this job?') && drop.mutate()}>
              Skip
            </Btn>
            <Btn busy={mark.isPending} onClick={() => mark.mutate()}>
              I've applied
            </Btn>
            {app.channel === 'ats' ? (
              <Btn variant="primary" busy={finish.isPending} onClick={() => finish.mutate()}>
                Finish in browser
              </Btn>
            ) : (
              <a className="btn primary" href={file.job.applyUrl ?? file.job.url} target="_blank" rel="noopener noreferrer">
                Open the posting
              </a>
            )}
          </div>
        </div>
      ) : null}
      {open.length ? (
        <section>
          <h3>Questions waiting for your answer</h3>
          <ul className="t-plain">
            {open.map((q) => (
              <li key={q.id}>{q.question}</li>
            ))}
          </ul>
          <a className="t-all" href="#/today">
            Answer them on Today
          </a>
        </section>
      ) : null}
      <section>
        <h3>What was filled</h3>
        <FormSection file={file} runs={runs.data?.runs ?? null} timeline={timeline} />
      </section>
    </div>
  );
}

/* ── History ────────────────────────────────────────────────────────── */

function History({ file, timeline }: { file: JobFile; timeline: TimelineEntry[] }) {
  const a = file.applications[0];
  const o = file.outcomes[0];
  return (
    <div className="t-history">
      {a ? (
        <Rows
          rows={[
            ['Sent', a.sentAt ? stamp(a.sentAt) : 'Not sent'],
            ['By', a.origin.startsWith('external') ? 'An outside agent' : a.channel === 'ats' ? 'The company form' : plain(a.channel)],
            ['Reply', o ? (o.replied ? `${plain(o.replyClass ?? 'reply')} after ${o.daysToReply ?? '?'} days` : 'No reply') : a.sentAt ? 'Waiting' : null],
          ]}
        />
      ) : null}
      {file.messages.length ? (
        <section>
          <h3>Replies</h3>
          <ul className="t-plain">
            {file.messages.map((m) => (
              <li key={m.id}>
                <Tag>{CLASS_LABEL[m.class as keyof typeof CLASS_LABEL] ?? plain(m.class)}</Tag> <a href={`#/inbox?message=${encodeURIComponent(m.id)}`}>{m.summary || m.subject}</a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section>
        <h3>Every step</h3>
        {timeline.length ? (
          <ul className="t-log">
            {[...timeline].reverse().map((t, i) => (
              <li key={i}>
                <time className="t-fig" dateTime={t.ts}>
                  {stamp(t.ts)}
                </time>
                {entryText(t)}
              </li>
            ))}
          </ul>
        ) : (
          <p className="t-calm">Nothing logged yet.</p>
        )}
      </section>
    </div>
  );
}

/* ── The panel ──────────────────────────────────────────────────────── */

export function JobPanel({ jobId, tab }: { jobId: string; tab: PanelTab }) {
  const file = useQuery({ queryKey: ['pipeline', 'job', jobId], queryFn: () => maybe<JobFile>(`/api/pipeline/jobs/${jobId}`) });
  const match = useQuery({ queryKey: ['match', 'job', jobId], queryFn: () => maybe<MatchView>(`/api/match/jobs/${jobId}`), enabled: tab === 'why' });
  const tl = useQuery({ queryKey: ['pipeline', 'timeline', jobId], queryFn: () => maybe<{ timeline: TimelineEntry[] }>(`/api/campaigns/jobs/${jobId}/timeline`), enabled: tab === 'form' || tab === 'history' });
  const close = () => {
    setParam('tab', null);
    setParam('job', null);
  };
  const f = file.data;
  const j = f?.job;
  const appId = f?.applications[0]?.id;
  const timeline = tl.data?.timeline ?? [];
  // The Apply tab is the by-hand lane's: shown for by-hand jobs, and whenever the address asks for it.
  const hand = f?.pipeline?.lane === 'hand';
  // Deep review is career-ops's, shown only while that integration is on.
  const deep = useCareerOpsOn();
  const tabs = TABS.filter((t) => (t.id !== 'apply' || hand || tab === 'apply') && (t.id !== 'deep' || deep || tab === 'deep'));
  return (
    <Panel
      title={j?.title ?? 'Job'}
      sub={j ? `${j.company}, ${j.remote ? 'remote' : j.location || 'location not given'}.${f?.pipeline ? ` ${f.pipeline.campaignId ? 'In a campaign' : 'Outside campaigns'}, last moved ${stamp(f.pipeline.updatedAt)}.` : ''}` : undefined}
      onClose={close}
      tabs={<LinkTabs label="Job details" current={tab} items={tabs.map((t) => ({ id: t.id, label: t.label, href: tabHref(t.id) }))} />}
    >
      {file.isLoading ? (
        <div className="skeleton" style={{ height: 320 }} />
      ) : !f ? (
        <p className="t-calm">This job is no longer here.</p>
      ) : tab === 'why' ? (
        <>
          <Why file={f} match={match.data} />
          {hand ? null : <LaneSwitch file={f} />}
        </>
      ) : tab === 'apply' ? (
        <ApplyTab file={f} />
      ) : tab === 'deep' ? (
        <DeepReviewTab jobId={jobId} />
      ) : tab === 'letter' ? (
        appId ? (
          <Letter key={appId} jobId={jobId} appId={appId} />
        ) : (
          <NothingWritten file={f} />
        )
      ) : tab === 'form' ? (
        <FormTab file={f} timeline={timeline} />
      ) : (
        <History file={f} timeline={timeline} />
      )}
    </Panel>
  );
}

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, maybe, optional, post, put, type Application, type FollowUps, type InboxClass, type InboxMessage, type InboxStatus } from '../api';
import { setParam, useRoute } from '../App';
import { clock, day, pct, plain, stamp } from '../kit';
import { Btn, ago, useToast } from '../ui';
import { CLASS_LABEL } from '../pages/Inbox';
import { LinkTabs, Panel, Rows, Tag } from './components';
import { PractiseWithCareerOps } from './CareerOps';
import './inbox.css';

/* Inbox: replies sorted and linked to their application. docs/build/TALLY-PLAN.md, section 5. */

type Tab = 'replies' | 'followups';

/** Kinds that want the owner; the rest are for the record. */
const WANTS_YOU: InboxClass[] = ['interview_invite', 'assessment', 'offer', 'recruiter_question'];
const ORDER: InboxClass[] = ['interview_invite', 'assessment', 'offer', 'recruiter_question', 'rejection', 'confirmation_received', 'verification_code', 'other'];
const VIA: Record<InboxMessage['via'], string> = { rules: 'by rule', ai: 'by Claude', fallback: 'by rule (Claude was unavailable)', owner: 'by you' };

/** A time today, "Yesterday", a weekday this week, or a date. */
function when(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  const days = Math.floor((new Date(now.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
  if (days <= 0) return clock(iso);
  if (days === 1) return 'Yesterday';
  if (days < 7) return d.toLocaleDateString(undefined, { weekday: 'short' });
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function useRefresh() {
  const qc = useQueryClient();
  return () => {
    for (const k of ['inbox', 'shell', 'today', 'applications', 'pipeline']) qc.invalidateQueries({ queryKey: [k] });
  };
}

/* ── One message ────────────────────────────────────────────────────── */

function Message({ id }: { id: string }) {
  const toast = useToast();
  const refresh = useRefresh();
  const { data, isLoading } = useQuery({ queryKey: ['inbox', 'message', id], queryFn: () => maybe<{ message: InboxMessage }>(`/api/inbox/messages/${encodeURIComponent(id)}`) });
  const m = data?.message;
  const [fixing, setFixing] = useState(false);
  const [fix, setFix] = useState<{ class: InboxClass; applicationId: string }>({ class: 'other', applicationId: '' });
  const apps = useQuery({ queryKey: ['applications', 'all'], queryFn: () => api<{ applications: Application[] }>('/api/applications'), enabled: fixing });
  const done = useMutation({ mutationFn: (v: boolean) => post(`/api/inbox/messages/${encodeURIComponent(id)}/done`, { done: v }), onSuccess: refresh, onError: toast.error });
  const correct = useMutation({
    mutationFn: () => put(`/api/inbox/messages/${encodeURIComponent(id)}`, { class: fix.class, applicationId: fix.applicationId || null }),
    onSuccess: () => (toast.success('Corrected. The application follows your correction.'), setFixing(false), refresh()),
    onError: toast.error,
  });
  const draft = useMutation({
    mutationFn: (a: 'done' | 'dismiss') => post(`/api/inbox/drafts/${encodeURIComponent(id)}/${a}`),
    onSuccess: (_r, a) => (toast.success(a === 'done' ? 'Marked as sent by you.' : 'Draft thrown away.'), refresh()),
    onError: toast.error,
  });
  const close = () => setParam('message', null);

  if (isLoading)
    return (
      <Panel title="Message" onClose={close}>
        <div className="skeleton" style={{ height: 300 }} />
      </Panel>
    );
  if (!m)
    return (
      <Panel title="Message" onClose={close}>
        <p className="t-calm">This message is no longer here.</p>
      </Panel>
    );
  const links = [...new Set([...m.schedulingLinks, ...(m.class === 'verification_code' ? [] : m.links)])].slice(0, 8);
  return (
    <Panel
      title={m.subject || '(no subject)'}
      sub={`${m.company ?? m.from}, ${stamp(m.receivedAt)}.${m.role ? ` For ${m.role}.` : ''}`}
      onClose={close}
    >
      {m.suspicious ? (
        <p className="t-warn" role="alert">
          <Tag tone="signal">Held for review</Tag> This looks like an imitation of an employer or an application system, or it tries to give instructions. Nothing was done with it. Do not follow its links unless you are sure who sent it.
        </p>
      ) : m.needsReview ? (
        <p className="t-warn">
          <Tag tone="signal">Check this</Tag> The sorting was not sure about this one. Check the kind and the application below.
        </p>
      ) : null}
      <div className="t-verdict-row">
        <Tag tone="strong">{CLASS_LABEL[m.class] ?? m.class}</Tag>
        <p>{m.summary || 'No summary.'}</p>
      </div>

      <div className="t-msg-acts">
        {m.jobId ? (
          <a className="btn" href={`#/applications?job=${encodeURIComponent(m.jobId)}&tab=history`}>
            Open the application
          </a>
        ) : null}
        {m.planId ? (
          <a className="btn" href={`#/inbox?sub=learning&plan=${encodeURIComponent(m.planId)}`}>
            Open the prep plan
          </a>
        ) : null}
        <Btn variant={m.done ? 'quiet' : 'primary'} busy={done.isPending} onClick={() => done.mutate(!m.done)}>
          {m.done ? 'Mark as new' : 'Mark as handled'}
        </Btn>
      </div>

      <section>
        <Rows
          rows={[
            ['From', m.from],
            ['Reply by', m.deadline ? stamp(m.deadline) : ''],
            ['Interview', m.interviewShown ?? (m.interviewDate ? stamp(m.interviewDate) : '')],
            ['Stage', m.stage ? `${plain(m.stage.from)} to ${plain(m.stage.to)}` : ''],
          ]}
        />
      </section>

      {!m.suspicious && links.length ? (
        <section>
          <h3>Links in the message</h3>
          <ul className="t-plain">
            {links.map((l) => (
              <li key={l}>
                {m.schedulingLinks.includes(l) ? 'Scheduling: ' : ''}
                <a href={l} target="_blank" rel="noopener noreferrer nofollow">
                  {l.replace(/^https?:\/\//, '').slice(0, 90)}
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {m.class === 'interview_invite' || m.class === 'assessment' ? <PractiseWithCareerOps company={m.company} role={m.role} /> : null}

      {m.questions.length ? (
        <section>
          <h3>What they asked</h3>
          <ul className="t-plain">
            {m.questions.map((q, i) => (
              <li key={i}>
                {q}
                {m.unanswered.includes(q) ? <span className="t-dim"> Not in your answer bank yet: it waits on Today.</span> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {m.draft ? (
        <section>
          <h3>
            Drafted reply <span className="t-dim">{m.draft.status === 'queued' ? 'waiting for you' : m.draft.status === 'done' ? 'you sent it' : 'dismissed'}</span>
          </h3>
          <p className="t-fine" style={{ marginTop: 0 }}>
            Written from your answer bank. It is never sent for you: copy it into your mail if it is right.
          </p>
          <div className="t-doc">
            <div className="t-doc-subject">
              To {m.draft.to}, <b>{m.draft.subject}</b>
            </div>
            <p>{m.draft.body}</p>
          </div>
          {m.draft.status === 'queued' ? (
            <div className="t-msg-acts">
              <Btn size="sm" busy={draft.isPending && draft.variables === 'done'} onClick={() => draft.mutate('done')}>
                I sent it
              </Btn>
              <Btn size="sm" variant="quiet" busy={draft.isPending && draft.variables === 'dismiss'} onClick={() => draft.mutate('dismiss')}>
                Throw it away
              </Btn>
            </div>
          ) : null}
        </section>
      ) : null}

      {m.preview ? (
        <section>
          <h3>The message</h3>
          <div className="t-mail">{m.preview}</div>
        </section>
      ) : m.class === 'verification_code' ? (
        <p className="t-fine">Verification mail keeps no text, links or code here: the code goes to the form that asked for it and expires after 15 minutes.</p>
      ) : null}

      <section>
        <h3>Why it was sorted this way</h3>
        <p className="t-fine" style={{ marginTop: 0 }}>
          {CLASS_LABEL[m.class]}, {VIA[m.via] ?? m.via}
          {m.via === 'owner' || !m.confidence ? '' : ` (${pct(m.confidence)} sure)`}. {m.reason || ''}
          {m.link.reasons.length ? ` Linked because: ${m.link.reasons.join('; ')}.` : ''}
          {m.link.ambiguous ? ' More than one application fits, so it was left for you.' : ''}
        </p>
        {fixing ? (
          <form
            className="t-fix"
            onSubmit={(e) => {
              e.preventDefault();
              correct.mutate();
            }}
          >
            <label>
              Kind
              <select className="select" value={fix.class} onChange={(e) => setFix({ ...fix, class: e.target.value as InboxClass })}>
                {ORDER.filter((c) => c !== 'verification_code' || m.class === 'verification_code').map((c) => (
                  <option key={c} value={c}>
                    {CLASS_LABEL[c]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Application
              <select className="select" value={fix.applicationId} onChange={(e) => setFix({ ...fix, applicationId: e.target.value })} disabled={apps.isLoading}>
                <option value="">Not linked</option>
                {(apps.data?.applications ?? []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.job ? `${a.job.company}, ${a.job.title}` : a.id}
                  </option>
                ))}
              </select>
            </label>
            <div className="t-msg-acts">
              <Btn type="button" size="sm" variant="quiet" onClick={() => setFixing(false)}>
                Cancel
              </Btn>
              <Btn type="submit" size="sm" busy={correct.isPending}>
                Save the correction
              </Btn>
            </div>
          </form>
        ) : (
          <Btn size="sm" variant="quiet" onClick={() => (setFix({ class: m.class, applicationId: m.applicationId ?? '' }), setFixing(true))}>
            Correct the kind or application
          </Btn>
        )}
      </section>
    </Panel>
  );
}

/* ── Follow-ups ─────────────────────────────────────────────────────── */

function FollowUpsTab() {
  const toast = useToast();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ['inbox', 'followups'], queryFn: () => optional<FollowUps>('/api/inbox/followups') });
  const [sure, setSure] = useState(false);
  const run = useMutation({
    mutationFn: () => post<{ sent: number; rehearsed: number; capReached: boolean; writerUnavailable: boolean }>('/api/inbox/followups/run'),
    onSuccess: (r) => {
      setSure(false);
      toast.info(r.writerUnavailable ? 'The writer is not available, so nothing was sent.' : `${r.sent} sent${r.rehearsed ? `, ${r.rehearsed} rehearsed` : ''}${r.capReached ? '. Today’s limit is reached.' : '.'}`);
      qc.invalidateQueries({ queryKey: ['inbox', 'followups'] });
    },
    onError: toast.error,
  });
  if (isLoading) return <div className="skeleton" style={{ height: 240, marginTop: 16 }} />;
  if (!data) return <p className="t-calm t-pad">Follow-ups are not part of this build.</p>;
  const group = (title: string, items: FollowUps['due'], note: (c: FollowUps['due'][number]) => string) =>
    items.length ? (
      <section key={title}>
        <h2>
          {title} <span className="t-dim t-fig">{items.length}</span>
        </h2>
        <ul className="t-msgs">
          {items.slice(0, 50).map((c) => (
            <li key={c.applicationId}>
              <a href={`#/applications?job=${encodeURIComponent(c.jobId)}`}>{c.company}</a>
              <time>{note(c)}</time>
              <p>
                {c.title}, sent {day(c.sentAt)}
                {c.dryRun ? ', rehearsal' : ''}
              </p>
            </li>
          ))}
        </ul>
      </section>
    ) : null;
  return (
    <div className="t-follow">
      <div className="t-conn">
        <span>
          One polite follow-up, once: only to an address the posting published, only when nobody replied, never after a rejection. {data.today} of {data.perDay} sent today.
        </span>
        {data.due.length ? (
          sure ? (
            <span className="t-msg-acts">
              <Btn size="sm" variant="quiet" onClick={() => setSure(false)}>
                Cancel
              </Btn>
              <Btn size="sm" variant="primary" busy={run.isPending} onClick={() => run.mutate()}>
                Send {data.due.length} now
              </Btn>
            </span>
          ) : (
            <Btn size="sm" onClick={() => setSure(true)}>
              Send the due ones now
            </Btn>
          )
        ) : null}
      </div>
      {group('Due now', data.due, (c) => (c.to ? `To ${c.to}` : ''))}
      {group('Waiting', data.waiting, (c) => `Due ${day(c.dueAt)}`)}
      {group('Will not be sent', data.blocked, (c) => c.blocked ?? '')}
      <section>
        <h2>Sent and rehearsed</h2>
        {data.log.length ? (
          <ul className="t-msgs">
            {data.log.map((f, i) => (
              <li key={`${f.applicationId}-${i}`} className="read">
                <b>{f.company ?? 'Unknown company'}</b>
                <time>{ago(f.sentAt ?? f.createdAt)}</time>
                <p>
                  {plain(f.status)}: {f.subject}
                  {f.to ? `, to ${f.to}` : ''}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="t-calm">None yet.</p>
        )}
      </section>
    </div>
  );
}

/* ── The page ───────────────────────────────────────────────────────── */

export default function Inbox() {
  const [, params] = useRoute();
  const toast = useToast();
  const refresh = useRefresh();
  const tab: Tab = params.get('tab') === 'followups' ? 'followups' : 'replies';
  const cls = params.get('class') as InboxClass | null;
  const view = params.get('view');
  const openId = params.get('message');
  const query = new URLSearchParams({ limit: '200' });
  if (cls) query.set('class', cls);
  if (view === 'review') query.set('review', '1');
  if (view === 'unlinked') query.set('unlinked', '1');
  const { data, isLoading } = useQuery({ queryKey: ['inbox', 'messages', cls, view], queryFn: () => optional<{ items: InboxMessage[]; total: number }>(`/api/inbox/messages?${query}`), refetchInterval: 60_000 });
  const status = useQuery({ queryKey: ['inbox', 'status'], queryFn: () => optional<InboxStatus>('/api/inbox/status'), refetchInterval: 60_000 });
  const poll = useMutation({
    mutationFn: () => post<{ handled: number }>('/api/inbox/poll'),
    onSuccess: (r) => (toast.info(r.handled ? `${r.handled} new ${r.handled === 1 ? 'message' : 'messages'}.` : 'No new mail.'), refresh()),
    onError: toast.error,
  });
  const st = status.data;
  const list = data?.items ?? [];
  const waiting = list.filter((m) => !m.done && (WANTS_YOU.includes(m.class) || m.needsReview)).length;
  const filter = view ? `view:${view}` : cls ? `class:${cls}` : '';
  const setFilter = (v: string) => {
    const [k, val] = v.split(':');
    setParam('view', k === 'view' ? val : null);
    setParam('class', k === 'class' ? val : null);
  };

  return (
    <div className={`t-inbox ${openId ? 'has-panel' : ''}`}>
      <div className="t-inbox-list">
        <header>
          <h1>Inbox</h1>
          <p>Replies to your applications, sorted out for you. Nothing is ever answered for you.</p>
        </header>
        <LinkTabs
          label="Inbox"
          current={tab}
          items={[
            { id: 'replies', label: 'Replies', href: '#/inbox', count: waiting || null },
            { id: 'followups', label: 'Follow-ups', href: '#/inbox?tab=followups' },
            { id: 'prep', label: 'Interview prep', href: '#/inbox?sub=learning' },
          ]}
        />
        {tab === 'followups' ? (
          <FollowUpsTab />
        ) : (
          <>
            <div className="t-conn">
              {st === undefined ? (
                <span />
              ) : st === null || data === null ? (
                <span>The mailbox reader is not part of this build.</span>
              ) : st.lastError ? (
                <span className="t-hot">
                  <i className="t-sq hot" aria-hidden="true" />
                  The last check failed {ago(st.lastError.at)}: {st.lastError.message}
                </span>
              ) : !st.enabled ? (
                <span>
                  <i className="t-sq off" aria-hidden="true" />
                  The mailbox is not connected, so replies are not read.
                </span>
              ) : (
                <span>
                  <i className="t-sq" aria-hidden="true" />
                  {st.lastPoll ? `Reading the mailbox. Last check ${when(st.lastPoll.at)}.` : 'Reading the mailbox. Not checked yet.'}
                  {st.codes.waiting ? ' A form is waiting for a verification code.' : ''}
                </span>
              )}
              <span className="t-msg-acts">
                {st?.enabled ? (
                  <Btn size="sm" variant="quiet" busy={poll.isPending} onClick={() => poll.mutate()}>
                    Check now
                  </Btn>
                ) : null}
                <a className="t-all" href="#/settings">
                  Mailbox settings
                </a>
              </span>
            </div>
            <div className="t-inbox-filter">
              <select className="select" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Show">
                <option value="">Everything</option>
                {st?.review || view === 'review' ? <option value="view:review">Needs a look ({st?.review ?? 0})</option> : null}
                {st?.unlinked || view === 'unlinked' ? <option value="view:unlinked">Not linked to an application ({st?.unlinked ?? 0})</option> : null}
                {ORDER.filter((c) => st?.counts.all[c] || c === cls).map((c) => (
                  <option key={c} value={`class:${c}`}>
                    {CLASS_LABEL[c]} ({st?.counts.all[c] ?? 0})
                  </option>
                ))}
              </select>
            </div>
            {isLoading ? (
              <div className="skeleton" style={{ height: 300, marginTop: 12 }} />
            ) : list.length ? (
              <ul className="t-msgs">
                {list.map((m) => (
                  <li key={m.id} className={`${m.done ? 'read' : ''}`} aria-current={openId === m.id ? 'true' : undefined} data-testid="inbox-message">
                    <a href={`#/inbox?message=${encodeURIComponent(m.id)}${cls ? `&class=${cls}` : ''}${view ? `&view=${view}` : ''}`}>{m.company ?? m.from.replace(/<.*>/, '').trim()}</a>
                    <time dateTime={m.receivedAt} title={stamp(m.receivedAt)}>
                      {when(m.receivedAt)}
                    </time>
                    <p>{m.subject || '(no subject)'}</p>
                    <div className="t-for">
                      <Tag tone={m.suspicious || m.needsReview ? 'signal' : WANTS_YOU.includes(m.class) && !m.done ? 'strong' : undefined}>
                        {m.suspicious ? 'Held for review' : m.needsReview ? 'Check this' : (CLASS_LABEL[m.class] ?? m.class)}
                      </Tag>
                      <span>
                        {m.role ?? (m.class === 'verification_code' || m.class === 'other' ? '' : 'Not linked to an application')}
                        {m.deadline ? `. Reply by ${stamp(m.deadline)}` : ''}
                        {m.draft?.status === 'queued' ? '. A reply is drafted' : ''}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="t-calm t-pad">{cls || view ? 'Nothing of this kind.' : 'No replies yet. When an employer writes back, it shows up here sorted and linked to its application.'}</p>
            )}
            {list.length ? <p className="t-fine">Only mail that matches the job search is kept here. Everything else stays in your mailbox, untouched.</p> : null}
          </>
        )}
      </div>
      {openId && tab === 'replies' ? <Message key={openId} id={openId} /> : null}
    </div>
  );
}

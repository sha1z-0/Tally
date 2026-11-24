import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, del, post, type PipelineState, type Shell, type TodayData, type TodayItem } from '../api';
import { useShell } from '../App';
import { clock } from '../kit';
import { Btn, useToast } from '../ui';
import { CountStrip, Figures, Seg, Steps, Tag, stepsDone, timeLeft, type StripJob } from './components';
import { leadHref, SentMeter, shortDay, type LeadReview } from './Leads';
import './today.css';

/* Today: what happened, what needs the owner, what's moving. docs/build/TALLY-PLAN.md, section 5. */

const usd = (n: number) => `$${n.toFixed(2)}`;
/** A time today, or a short date for anything older. */
const when = (iso: string) => (new Date(iso).toDateString() === new Date().toDateString() ? clock(iso) : new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }));
const jobHref = (jobId: string) => `#/applications?job=${encodeURIComponent(jobId)}`;
const stripHref = (j: StripJob) => (j.furthest === 'scored' ? `#/applications?sub=jobs&id=${encodeURIComponent(j.jobId)}` : jobHref(j.jobId));

const KIND: Record<TodayItem['kind'], string> = { ready: 'Ready for you', question: 'Form question', captcha: 'CAPTCHA', finish: 'To finish', draft: 'Draft', reply: 'Reply' };

const sentence = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** The state of a job in words, for the In progress list. */
function nowWords(r: TodayData['inProgress'][number]): string {
  switch (r.state as PipelineState) {
    case 'selected':
      return r.score !== null ? `Scored ${r.score}, next` : 'Picked, next';
    case 'writing':
      return 'Writing the letter';
    case 'written':
      return 'Written, waiting its turn';
    case 'filling':
      return 'Filling the form';
    case 'verified':
      return 'Form checked';
    case 'needs_you':
      return 'Waiting on you';
    case 'submitted':
      return `Sent ${clock(r.sentAt ?? r.updatedAt)}`;
    case 'rehearsed':
      return `Rehearsed ${clock(r.updatedAt)}, not sent`;
    default:
      return r.state;
  }
}

function useRefresh() {
  const qc = useQueryClient();
  return () => {
    for (const k of ['today', 'shell', 'questions', 'pipeline', 'applications', 'campaigns', 'leads']) qc.invalidateQueries({ queryKey: [k] });
  };
}

/** Why nothing is running, and the fix. Null while something runs. */
function Stopped({ shell, data }: { shell: Shell; data: TodayData }) {
  const toast = useToast();
  const refresh = useRefresh();
  const paused = shell.campaigns.filter((c) => c.status === 'paused');
  const active = shell.campaigns.filter((c) => c.status === 'active');
  const clear = useMutation({ mutationFn: () => del('/api/kill'), onSuccess: () => (toast.success('Cleared. Resume a campaign to carry on.'), refresh()), onError: toast.error });
  const resume = useMutation({
    mutationFn: () => Promise.all(paused.map((c) => post(`/api/campaigns/${c.id}/resume`))),
    onSuccess: () => (toast.success(paused.length === 1 ? 'Resumed.' : `Resumed ${paused.length} campaigns.`), refresh()),
    onError: toast.error,
  });

  let text: string;
  let fix: React.ReactNode = null;
  if (shell.kill) {
    text = `Everything is stopped: ${shell.kill.reason}.`;
    fix = shell.stopFile ? (
      <span className="t-banner-note">Delete data/STOP to clear it.</span>
    ) : (
      <Btn size="sm" busy={clear.isPending} onClick={() => clear.mutate()} data-testid="kill-clear">
        Clear the stop
      </Btn>
    );
  } else if (!data.setup.apiKey) {
    text = 'Claude is not connected, so nothing can be scored or written.';
    fix = (
      <a className="btn sm" href="#/settings">
        Add your API key
      </a>
    );
  } else if (data.spend.overBudget) {
    text = `This month's ${usd(data.spend.budget)} budget is used up, so campaigns wait until next month.`;
    fix = (
      <a className="btn sm" href="#/settings">
        Change the budget
      </a>
    );
  } else if (!shell.campaigns.length) {
    text = 'No campaign yet. A campaign finds jobs, scores them and applies for you.';
    fix = (
      <a className="btn sm primary" href="#/campaigns?new=1">
        Start a campaign
      </a>
    );
  } else if (!active.length && paused.length) {
    text = paused.length === 1 ? `${paused[0].name} is paused.` : `All ${paused.length} campaigns are paused.`;
    fix = (
      <Btn size="sm" busy={resume.isPending} onClick={() => resume.mutate()}>
        Resume
      </Btn>
    );
  } else if (!active.length) {
    text = 'No campaign is running.';
    fix = (
      <a className="btn sm" href="#/campaigns">
        Open campaigns
      </a>
    );
  } else if (data.next.openAt) {
    text = `Outside working hours. Campaigns start again at ${clock(data.next.openAt)}.`;
  } else return null;

  return (
    <div className="t-banner" role="status">
      <span>{text}</span>
      {fix}
    </div>
  );
}

/* ── The needs-you queue ────────────────────────────────────────────── */

function itemTitle(q: TodayItem): string {
  if (q.kind === 'reply') return q.title;
  if (q.kind === 'question') return q.question;
  return `${q.company}, ${q.title}`;
}

function itemDetail(q: TodayItem): string {
  switch (q.kind) {
    case 'reply':
      return q.detail;
    case 'question':
      return q.company ? `${q.company}, ${q.title}` : 'No job attached';
    case 'captcha':
      return 'Form filled and checked. One click from you.';
    case 'finish':
      return q.detail || 'Needs a person to finish it.';
    case 'draft':
      return 'Letter and CV are written. Read them, then approve.';
    case 'ready':
      return [q.grade ? `${q.grade} grade.` : '', sentence(q.detail), q.deadline ? timeLeft(q.deadline) : ''].filter(Boolean).join(' ');
  }
}

/** What a field kind asks for, when there are no options to pick from. */
const placeholder = (kind: string) =>
  kind === 'number' ? 'A number' : kind === 'date' ? 'A date' : kind === 'url' ? 'A link' : kind === 'email' ? 'An email address' : kind === 'phone' || kind === 'tel' ? 'A phone number' : 'Your answer, exactly as it should go on the form';

function QuestionOpen({ q }: { q: Extract<TodayItem, { kind: 'question' }> }) {
  const toast = useToast();
  const refresh = useRefresh();
  const [answer, setAnswer] = useState('');
  const save = useMutation({
    mutationFn: () => post<{ requeued: string[] }>(`/api/master/questions/${q.id}/answer`, { answer: answer.trim() }),
    onSuccess: (r) => {
      const n = r.requeued?.length ?? 0;
      toast.success(`Saved to your answer bank.${n ? ` ${n} job${n === 1 ? '' : 's'} went back in the queue.` : ''}`);
      refresh();
    },
    onError: toast.error,
  });
  const ignore = useMutation({ mutationFn: () => post(`/api/master/questions/${q.id}/ignore`), onSuccess: refresh, onError: toast.error });
  const long = q.fieldKind === 'textarea' || q.fieldKind === 'richtext';
  return (
    <>
      <div className="t-ask">
        {q.options.length > 0 && q.options.length <= 4 ? (
          <Seg label="Your answer" items={q.options.map((o) => ({ id: o, label: o }))} value={answer} onChange={setAnswer} />
        ) : q.options.length > 4 ? (
          <select className="select" value={answer} onChange={(e) => setAnswer(e.target.value)} aria-label="Your answer">
            <option value="">Choose one</option>
            {q.options.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        ) : long ? (
          <textarea className="textarea" rows={3} value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder={placeholder(q.fieldKind)} aria-label="Your answer" />
        ) : (
          <input className="input" value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder={placeholder(q.fieldKind)} aria-label="Your answer" />
        )}
      </div>
      <div className="t-ask-row">
        <small>
          {q.unblocks ? `Also unblocks ${q.unblocks} other application${q.unblocks === 1 ? '' : 's'}.` : 'Saved to your answer bank, so no form asks again.'}
        </small>
        <div className="t-ask-actions">
          <Btn size="sm" variant="quiet" busy={ignore.isPending} onClick={() => ignore.mutate()}>
            Ignore
          </Btn>
          <Btn size="sm" variant="primary" busy={save.isPending} disabled={!answer.trim()} onClick={() => save.mutate()}>
            Save and continue
          </Btn>
        </div>
      </div>
    </>
  );
}

/** The one button a row gets: it does the real thing, or opens the item in full. */
function ItemAction({ q, open, primary, size }: { q: TodayItem; open: () => void; primary?: boolean; size?: 'sm' }) {
  const toast = useToast();
  const refresh = useRefresh();
  const finish = useMutation({
    mutationFn: () => post(`/api/applications/${(q as { applicationId: string }).applicationId}/finish`),
    onSuccess: () => toast.success('A browser window is open with the form filled in. Submit it there, then mark it applied.'),
    onError: toast.error,
  });
  const v = primary ? 'primary' : undefined;
  const cls = `btn${size ? ` ${size}` : ''}${primary ? ' primary' : ''}`;
  switch (q.kind) {
    case 'question':
      return primary ? null : (
        <Btn size={size} onClick={open}>
          Answer
        </Btn>
      );
    case 'captcha':
    case 'finish':
      return q.applicationId && q.channel === 'ats' ? (
        <Btn size={size} variant={v} busy={finish.isPending} onClick={() => finish.mutate()}>
          Finish in browser
        </Btn>
      ) : (
        <a className={cls} href={q.url} target="_blank" rel="noopener noreferrer" onClick={() => setTimeout(refresh, 4000)}>
          Open the posting
        </a>
      );
    case 'draft':
      return (
        <a className={cls} href={`#/applications?job=${encodeURIComponent(q.jobId)}&tab=letter`}>
          Review draft
        </a>
      );
    case 'reply':
      return (
        <a className={cls} href={q.href}>
          Open reply
        </a>
      );
    case 'ready':
      return q.how === 'form' && q.applicationId ? (
        <Btn size={size} variant={v} busy={finish.isPending} onClick={() => finish.mutate()}>
          Open the filled form
        </Btn>
      ) : (
        <a className={cls} href={`#/applications?job=${encodeURIComponent(q.jobId)}&tab=apply`}>
          {q.how === 'email' ? 'Read and send' : 'Open the ready-to-paste view'}
        </a>
      );
  }
}

function MarkApplied({ applicationId }: { applicationId: string }) {
  const toast = useToast();
  const refresh = useRefresh();
  const mark = useMutation({ mutationFn: () => post(`/api/applications/${applicationId}/mark-applied`), onSuccess: () => (toast.success('Marked as applied.'), refresh()), onError: toast.error });
  return (
    <Btn size="sm" variant="quiet" busy={mark.isPending} onClick={() => mark.mutate()}>
      I've applied
    </Btn>
  );
}

function NeedsYou({ queue, next }: { queue: TodayItem[]; next: string | null }) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const key = (q: TodayItem) => `${q.kind}:${q.id}`;
  const first = queue.find((q) => key(q) === openKey) ?? queue[0];
  const rest = queue.filter((q) => q !== first);
  const shown = all ? rest : rest.slice(0, 6);

  return (
    <section className="t-today-col t-needs" aria-labelledby="needs-you">
      <h2 id="needs-you">
        Needs you{' '}
        <span>{queue.length ? `${queue.length} ${queue.length === 1 ? 'thing' : 'things'} only you can do` : null}</span>
      </h2>
      {!first ? (
        <p className="t-calm">
          Nothing needs you right now.{next ? ` ${next}` : ''}
        </p>
      ) : (
        <>
          <article className="t-open" key={key(first)}>
            <h3>{itemTitle(first)}</h3>
            <p className="t-who">
              <Tag tone={first.kind === 'reply' ? 'strong' : 'signal'}>{KIND[first.kind]}</Tag>
              {itemDetail(first)}
            </p>
            {first.kind === 'question' ? (
              <QuestionOpen q={first} />
            ) : (
              <div className="t-ask-row">
                <small />
                <div className="t-ask-actions">
                  {(first.kind === 'captcha' || first.kind === 'finish' || (first.kind === 'ready' && first.how !== 'email')) && first.applicationId ? (
                    <MarkApplied applicationId={first.applicationId} />
                  ) : null}
                  <ItemAction q={first} open={() => undefined} primary size="sm" />
                </div>
              </div>
            )}
          </article>
          {rest.length ? (
            <ul className="t-next">
              {shown.map((q) => (
                <li key={key(q)}>
                  <div>
                    <b>{itemTitle(q)}</b>
                    <p>
                      <Tag tone={q.kind === 'reply' ? 'strong' : 'signal'}>{KIND[q.kind]}</Tag>
                      {itemDetail(q)}
                    </p>
                  </div>
                  <ItemAction q={q} open={() => setOpenKey(key(q))} size="sm" />
                </li>
              ))}
            </ul>
          ) : null}
          {rest.length > shown.length ? (
            <button type="button" className="t-textbtn t-more" onClick={() => setAll(true)}>
              Show {rest.length - shown.length} more
            </button>
          ) : null}
        </>
      )}
      <p>
        <a className="t-all" href="#/today?sub=questions&status=answered">
          Questions you have answered
        </a>
      </p>
      <LeadsToReview />
    </section>
  );
}

/** Lead emails waiting on the owner: drafts ready to send and follow-ups due. Hidden when there are none. */
function LeadsToReview() {
  const { data } = useQuery({ queryKey: ['leads', 'review'], queryFn: () => api<LeadReview>('/api/leads/review'), refetchInterval: 30_000 });
  if (!data || (!data.drafts.length && !data.followUps.length)) return null;
  const d = data.drafts.length;
  const f = data.followUps.length;
  const daysSince = (iso: string | null) => (iso ? Math.max(1, Math.floor((Date.now() - Date.parse(iso)) / 86_400_000)) : 0);
  const first = data.drafts[0] ?? data.followUps[0];
  return (
    <div className="t-leads-review" aria-labelledby="leads-review">
      <h2 id="leads-review">
        Leads to review{' '}
        <span>{[d && `${d} draft${d === 1 ? '' : 's'} ready to send`, f && `${f} follow-up${f === 1 ? '' : 's'} due`].filter(Boolean).join(', ')}</span>
      </h2>
      <ul>
        {data.drafts.slice(0, 6).map((l) => (
          <li key={l.id}>
            <a href={leadHref(l.id, 'email')}>{l.company}</a>
            <small>{l.top?.title ?? ''}</small>
            <b>Draft ready</b>
          </li>
        ))}
        {data.followUps.slice(0, 4).map((l) => (
          <li key={l.id}>
            <a href={leadHref(l.id, 'email')}>{l.company}</a>
            <small>
              Sent {shortDay(l.sentAt)}, no reply in {daysSince(l.sentAt)} days
            </small>
            <b>Follow-up due</b>
          </li>
        ))}
      </ul>
      <div className="t-leads-review-foot">
        <SentMeter sent={data.sentToday} cap={data.cap} />
        {first ? (
          <a className="btn sm" href={leadHref(first.id, 'email')}>
            {data.drafts.length ? 'Review the first draft' : 'Review the first follow-up'}
          </a>
        ) : null}
      </div>
    </div>
  );
}

/* ── The page ───────────────────────────────────────────────────────── */

export default function Today() {
  const toast = useToast();
  const refresh = useRefresh();
  const shell = useShell();
  const { data, isError, refetch } = useQuery({ queryKey: ['today'], queryFn: () => api<TodayData>('/api/today'), refetchInterval: 20_000 });
  const s = shell.data;
  const active = s?.campaigns.filter((c) => c.status === 'active') ?? [];
  const scout = useMutation({ mutationFn: () => post('/api/campaigns/run-now'), onSuccess: () => (toast.info('Scouting now. New jobs appear here as they are found.'), refresh()), onError: toast.error });
  const pause = useMutation({
    mutationFn: () => Promise.all(active.map((c) => post(`/api/campaigns/${c.id}/pause`))),
    onSuccess: () => (toast.success(active.length === 1 ? 'Paused. Nothing more goes out until you resume.' : `Paused ${active.length} campaigns.`), refresh()),
    onError: toast.error,
  });

  const date = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });

  if (isError)
    return (
      <div className="t-today">
        <h1>Today</h1>
        <p className="t-calm">
          Today could not be loaded.{' '}
          <button type="button" className="t-textbtn" onClick={() => refetch()}>
            Try again
          </button>
        </p>
      </div>
    );
  if (!data || !s) return <div className="skeleton" style={{ height: 420 }} aria-label="Loading" />;

  const running = active.length > 0 && !s.kill;
  const nextLine = data.next.scoutAt
    ? `Next scout ${data.next.scoutAt === 'soon' ? 'soon' : `at ${clock(data.next.scoutAt)}`}.`
    : data.next.applyAt
      ? `Next application at ${clock(data.next.applyAt)}.`
      : null;
  const month = new Date().toLocaleDateString(undefined, { month: 'long' });

  return (
    <div className="t-today" data-testid="today">
      <header className="t-today-top">
        <div>
          <h1>Today</h1>
          <p>{date}</p>
        </div>
        {running ? (
          <div className="t-today-actions">
            <Btn variant="quiet" busy={scout.isPending} onClick={() => scout.mutate()}>
              Run a scout now
            </Btn>
            <Btn busy={pause.isPending} onClick={() => pause.mutate()}>
              Pause
            </Btn>
          </div>
        ) : null}
      </header>

      <Stopped shell={s} data={data} />

      {!s.onboarding.done && s.onboarding.ready < s.onboarding.total ? (
        <p className="t-setup">
          Setup is {s.onboarding.ready} of {s.onboarding.total} done. A voice bank, an answer bank and a mailbox make every application better.{' '}
          <a href="#/welcome">Continue setting up</a>
        </p>
      ) : null}

      <CountStrip
        jobs={data.strip}
        hrefFor={stripHref}
        note={data.stripCapped ? `One line per job found today, first ${data.strip.length.toLocaleString()} shown. Taller means it got further.` : undefined}
        totals={[
          { label: 'found', value: data.totals.found },
          { label: 'scored', value: data.totals.scored },
          { label: 'picked', value: data.totals.picked },
          { label: 'sent', value: data.totals.sent },
          { label: data.totals.needYou === 1 ? 'needs you' : 'need you', value: data.totals.needYou, hot: data.totals.needYou > 0 },
        ]}
      />

      <div className="t-today-cols">
        <NeedsYou queue={data.queue} next={nextLine} />

        <section className="t-today-col" aria-labelledby="in-progress">
          <h2 id="in-progress">
            In progress <span className="t-num">{data.inProgress.length || null}</span>
          </h2>
          {data.inProgress.length ? (
            <ul className="t-prog">
              {data.inProgress.slice(0, 8).map((r) => {
                const held = r.state === 'needs_you';
                return (
                  <li key={r.jobId}>
                    <a href={jobHref(r.jobId)}>{r.title}</a>
                    <Steps done={stepsDone(r.state)} held={held} />
                    <small>{r.company}</small>
                    <small className={held ? 'hot' : 't-fig'}>{nowWords(r)}</small>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="t-calm">Nothing in progress. A running campaign picks jobs here as it finds them.</p>
          )}
          <a className="t-all" href="#/applications">
            All applications
          </a>
        </section>

        <section className="t-today-col" aria-labelledby="spend">
          <h2 id="spend">Spend</h2>
          <Figures
            rows={[
              ['Today', usd(data.spend.today)],
              [month, usd(data.spend.month)],
              ['Budget', data.spend.budget ? usd(data.spend.budget) : 'None set'],
              ['Per application sent', data.spend.perSent !== null ? usd(data.spend.perSent) : 'None sent yet'],
            ]}
          />
          <div className="t-recent">
            <h2>Recent</h2>
            {data.recent.length ? (
              <ul>
                {data.recent.slice(0, 5).map((e) => (
                  <li key={e.id}>
                    <time className="t-fig" dateTime={e.ts}>
                      {when(e.ts)}
                    </time>
                    {e.jobId ? <a href={jobHref(e.jobId)}>{e.message}</a> : e.message}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="t-calm">Scouting, applications and replies are logged here as they happen.</p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

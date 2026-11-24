import { useEffect, useState, type ReactNode } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, post, put, type InboxClass } from '../api';
import { setParam, useRoute } from '../App';
import { stamp } from '../kit';
import { CLASS_LABEL } from '../pages/Inbox';
import { useCampaigns } from '../pages/Campaigns';
import { Btn, useToast } from '../ui';
import { LinkTabs, Panel, Rows, Seg, Steps, Tag } from './components';
import './applications.css';
import './leads.css';

/* Leads: companies that look like they are hiring people like the owner, and the short emails the owner sends them.
   Approved drawings: design/renders/leads/. Nothing is sent without the owner's click. */

/* ── Types (server/leads) ─────────────────────────────────────────── */

export type LeadView = 'all' | 'new' | 'draft' | 'sent' | 'followup' | 'replied' | 'skipped';
type Bucket = Exclude<LeadView, 'all'>;

export interface LeadSignal {
  id: string;
  kind: string;
  title: string;
  detail: string;
  source: string;
  url: string | null;
  at: string;
  jobId: string | null;
}

export interface Lead {
  id: string;
  campaignId: string | null;
  company: string;
  domain: string | null;
  blurb: string;
  why: string;
  state: 'new' | 'waiting' | 'draft' | 'sent' | 'replied' | 'skipped';
  bucket: Bucket;
  contact: { email: string | null; name: string | null; url: string | null; where: string | null; kind: 'site' | 'posting' | null; checkedAt: string | null };
  skipReason: string | null;
  reply: { messageId: string | null; class: string | null; at: string | null };
  foundAt: string;
  updatedAt: string;
  sentAt: string | null;
  followUp: { days: number; dueAt: string | null; sentAt: string | null; drafted: boolean };
  top: LeadSignal | null;
  signalCount: number;
}

interface FactUse {
  factId: string;
  kind?: string;
  phrase: string;
  text: string;
  source: string;
}

interface LeadEmail {
  id: string;
  kind: 'first' | 'follow_up';
  status: 'draft' | 'sending' | 'sent' | 'failed';
  to: string | null;
  subject: string;
  body: string;
  edited: boolean;
  facts: FactUse[];
  signals: string[];
  words: number;
  problems: string[];
  notes: string | null;
  error: string | null;
  sentAt: string | null;
  createdAt: string;
}

interface Day {
  sentToday: number;
  cap: number;
  draftsToday: number;
}

interface LeadList extends Day {
  counts: Record<LeadView, number>;
  needsYou: number;
  rows: Lead[];
  notAFit: number;
  enabled: boolean;
  mailbox: { connected: boolean; from: string | null };
}

interface LeadFile extends Day {
  lead: Lead;
  signals: LeadSignal[];
  emails: LeadEmail[];
  draft: LeadEmail | null;
  history: { at: string; text: string }[];
  mailbox: { connected: boolean; from: string | null };
  rules: { maxWords: number; cooldownDays: number };
}

export interface LeadReview extends Day {
  drafts: Lead[];
  followUps: Lead[];
}

/* ── Words ────────────────────────────────────────────────────────── */

export const LEAD_STEPS = ['Found', 'Address', 'Draft', 'Sent', 'Reply'] as const;

/** "Nov 22". */
export const shortDay = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '');

/** The lead's state in words, and whether it waits on the owner. */
export function leadNow(l: Lead): { text: string; hot?: boolean } {
  switch (l.bucket) {
    case 'draft':
      return { text: 'Draft ready for you', hot: true };
    case 'followup':
      return { text: l.followUp.drafted ? 'Follow-up ready for you' : 'Follow-up due', hot: true };
    case 'replied':
      return { text: l.reply.class && l.reply.class !== 'other' ? `Replied: ${(CLASS_LABEL[l.reply.class as InboxClass] ?? l.reply.class).toLowerCase()}` : 'Replied' };
    case 'sent':
      return { text: `Sent ${shortDay(l.followUp.sentAt ?? l.sentAt)}` };
    case 'skipped':
      return { text: l.skipReason === 'Not this company' ? 'Not this company' : 'Skipped by you' };
    default:
      if (l.state === 'waiting') return { text: 'Waiting: no public address' };
      return { text: l.contact.email ? 'Writing the draft' : 'Looking for a public address' };
  }
}

function leadProgress(l: Lead): { done: number; held: boolean } {
  switch (l.bucket) {
    case 'replied':
      return { done: 5, held: false };
    case 'followup':
      return { done: 4, held: true };
    case 'sent':
      return { done: 4, held: false };
    case 'draft':
      return { done: 3, held: true };
    case 'skipped':
      return { done: l.contact.email ? 3 : 1, held: false };
    default:
      return { done: l.contact.email ? 2 : 1, held: false };
  }
}

/** Where the address came from, short: "careers@ on their site", "address in the post", "no public address". */
function contactShort(l: Lead): string {
  if (!l.contact.email) return l.state === 'waiting' ? 'no public address' : 'looking on their site';
  if (l.contact.kind === 'posting') return `address ${l.contact.where ?? 'in their posting'}`;
  return `${l.contact.email.split('@')[0]}@ on their site`;
}

const hostPath = (url: string) => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');

/** A sent-today meter: "3 of 10 sent today". */
export function SentMeter({ sent, cap }: Pick<Day, 'cap'> & { sent: number }) {
  const share = cap ? Math.min(1, sent / cap) : 0;
  return (
    <span className="t-lead-meter">
      <b className="t-fig">
        {sent} of {cap}
      </b>
      <span>sent today</span>
      <span className="t-meter" role="img" aria-label={`${sent} of ${cap} lead emails sent today`}>
        <i style={{ width: `${share * 100}%` }} />
      </span>
    </span>
  );
}

function useRefresh() {
  const qc = useQueryClient();
  return () => {
    for (const k of ['leads', 'today', 'shell']) qc.invalidateQueries({ queryKey: [k] });
  };
}

/* ── The panel ────────────────────────────────────────────────────── */

export type LeadTab = 'why' | 'email' | 'history';

function tabHref(tab: LeadTab) {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [path, query] = raw.split('?');
  const p = new URLSearchParams(query ?? '');
  if (tab === 'why') p.delete('tab');
  else p.set('tab', tab);
  return `#/${path || 'applications'}?${p.toString()}`;
}

const FACT_LABEL: Record<string, string> = { skill: 'Stack', metric: 'Proof', achievement: 'Close work', project: 'Close work', experience: 'Close work', education: 'Study', certification: 'Certificate' };

/** The email's words, with the parts that carry a profile fact underlined. */
function Underlined({ text, facts }: { text: string; facts: FactUse[] }) {
  const phrases = facts.map((f) => f.phrase).filter((p) => p.length >= 4);
  const paras = text.split(/\n\s*\n/).filter((p) => p.trim());
  const mark = (p: string): ReactNode[] => {
    if (!phrases.length) return [p];
    const esc = phrases.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'));
    const re = new RegExp(`(${esc.join('|')})`, 'gi');
    return p.split(re).map((part, i) => (i % 2 ? <u key={i} className="t-fact" title="From your profile">{part}</u> : part));
  };
  return (
    <>
      {paras.map((p, i) => (
        <p key={i}>{mark(p)}</p>
      ))}
    </>
  );
}

function SkipButton({ lead, onDone }: { lead: Lead; onDone: () => void }) {
  const toast = useToast();
  const refresh = useRefresh();
  const skip = useMutation({
    mutationFn: (reason: string | null) => post(`/api/leads/${lead.id}/skip`, { reason: reason ?? undefined }),
    onSuccess: () => (toast.success(`Skipped ${lead.company}.`), refresh(), onDone()),
    onError: toast.error,
  });
  return (
    <Btn
      busy={skip.isPending}
      onClick={() => {
        const reason = window.prompt(`Skip ${lead.company}? A reason helps (optional).`, '');
        if (reason !== null) skip.mutate(reason.trim() || null);
      }}
    >
      Skip
    </Btn>
  );
}

function NotThisCompany({ lead, onDone }: { lead: Lead; onDone: () => void }) {
  const toast = useToast();
  const refresh = useRefresh();
  const block = useMutation({
    mutationFn: () => post(`/api/leads/${lead.id}/not-this-company`),
    onSuccess: () => (toast.success(`${lead.company} will not be suggested again.`), refresh(), onDone()),
    onError: toast.error,
  });
  return (
    <button type="button" className="t-textbtn" disabled={block.isPending} onClick={() => confirm(`Stop suggesting ${lead.company} for good?`) && block.mutate()}>
      Not this company
    </button>
  );
}

function WhyTab({ f, close }: { f: LeadFile; close: () => void }) {
  const toast = useToast();
  const refresh = useRefresh();
  const l = f.lead;
  const facts = (f.draft ?? [...f.emails].reverse().find((e) => e.status === 'sent'))?.facts ?? [];
  const look = useMutation({
    mutationFn: () => post<{ found: boolean }>(`/api/leads/${l.id}/contact`),
    onSuccess: (r) => (r.found ? toast.success('Found a public address.') : toast.info('Still no public address on their own pages.'), refresh()),
    onError: toast.error,
  });
  const open = l.bucket !== 'skipped' && l.bucket !== 'replied';
  return (
    <div className="t-lead-why">
      <p className="t-lead-summary">{l.why}</p>

      <section>
        <h3>
          Signals <span>{f.signals.length}, each with its source</span>
        </h3>
        <ul className="t-signals">
          {f.signals.map((s) => (
            <li key={s.id}>
              <b>{s.title}</b>
              <p>{s.detail}</p>
              <div>
                <Tag>{s.source}</Tag>
                {s.url ? (
                  <a href={s.url} target="_blank" rel="noopener noreferrer">
                    {hostPath(s.url)}
                  </a>
                ) : null}
                <span>{s.kind === 'roles_growth' ? `checked ${shortDay(s.at)}` : shortDay(s.at)}</span>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h3>
          What you bring <span>from your profile</span>
        </h3>
        {facts.length ? (
          <dl className="t-rows">
            {facts.map((x, i) => (
              <div key={`${x.factId}-${i}`}>
                <dt>{FACT_LABEL[x.kind ?? ''] ?? 'Fact'}</dt>
                <dd>
                  {x.text}
                  <small>{x.source}</small>
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="t-calm">Listed once the draft is written: only the facts it uses, each from your profile.</p>
        )}
      </section>

      <section>
        <h3>Contact</h3>
        {l.contact.email ? (
          <Rows
            rows={[
              ['Who', l.contact.name ?? 'Their team'],
              ['Address', l.contact.email],
              [
                'Found on',
                <>
                  {l.contact.url ? (
                    <a href={l.contact.url} target="_blank" rel="noopener noreferrer">
                      {hostPath(l.contact.url)}
                    </a>
                  ) : (
                    'Their posting'
                  )}
                  {l.contact.where ? `, ${l.contact.where}` : ''}
                  <small>Only addresses a company prints itself. Tally never guesses one.</small>
                </>,
              ],
            ]}
          />
        ) : (
          <div className="t-lead-wait">
            <p>
              <Tag>No public address</Tag> {l.state === 'waiting' ? `${l.company} prints no address on its own site or in its postings. It is looked at again in a week.` : `Looking on ${l.company}'s own pages.`} Tally never guesses one.
            </p>
            {l.domain ? (
              <Btn size="sm" busy={look.isPending} onClick={() => look.mutate()}>
                Look again now
              </Btn>
            ) : null}
          </div>
        )}
      </section>

      {open ? (
        <>
          <div className="t-final">
            {f.draft ? (
              <a className="btn primary" href={tabHref('email')}>
                {f.draft.kind === 'first' ? 'Read the draft' : 'Read the follow-up'}
              </a>
            ) : null}
            <SkipButton lead={l} onDone={close} />
          </div>
          <div className="t-lead-foot">
            <span className="t-fine">{f.draft ? 'Draft ready. Nothing is sent without your click.' : 'Nothing is sent without your click.'}</span>
            <NotThisCompany lead={l} onDone={close} />
          </div>
        </>
      ) : null}
    </div>
  );
}

function Draft({ f, d, close }: { f: LeadFile; d: LeadEmail; close: () => void }) {
  const toast = useToast();
  const refresh = useRefresh();
  const l = f.lead;
  const [editing, setEditing] = useState(false);
  const [subject, setSubject] = useState(d.subject);
  const [bodyText, setBody] = useState(d.body);
  const [notes, setNotes] = useState('');
  useEffect(() => {
    if (!editing) {
      setSubject(d.subject);
      setBody(d.body);
    }
  }, [d, editing]);
  const save = useMutation({
    mutationFn: () => put(`/api/leads/${l.id}/emails/${d.id}`, { subject, body: bodyText }),
    onSuccess: () => (setEditing(false), refresh(), toast.success('Saved.')),
    onError: toast.error,
  });
  const rewrite = useMutation({
    mutationFn: () => post(`/api/leads/${l.id}/draft`, { notes: notes.trim() }),
    onSuccess: () => (setNotes(''), setEditing(false), refresh(), toast.success('Rewritten.')),
    onError: toast.error,
  });
  const send = useMutation({
    mutationFn: async () => {
      if (editing) await put(`/api/leads/${l.id}/emails/${d.id}`, { subject, body: bodyText });
      return post(`/api/leads/${l.id}/send`, { emailId: d.id });
    },
    onSuccess: () => (setEditing(false), refresh(), toast.success(`Sent to ${l.contact.email} from your mailbox.`)),
    onError: toast.error,
  });
  const full = f.sentToday >= f.cap;
  const sources = [...new Set(d.facts.map((x) => x.source))];
  const usedSignals = f.signals.filter((s) => d.signals.includes(s.id));
  const sendable = !d.problems.length && !!l.contact.email && f.mailbox.connected && !full;
  return (
    <>
      <div className="t-doc-switch t-lead-draft-head">
        <h3>{d.kind === 'first' ? 'Draft' : 'Follow-up'}</h3>
        {editing ? (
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
        )}
      </div>
      {editing ? (
        <div className="t-edit">
          <input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} aria-label="Subject" />
          <textarea className="textarea" rows={14} value={bodyText} onChange={(e) => setBody(e.target.value)} aria-label="Email" />
        </div>
      ) : (
        <div className="t-doc">
          <div className="t-doc-subject">
            Subject <b>{d.subject}</b>
          </div>
          <Underlined text={d.body} facts={d.facts} />
        </div>
      )}

      <div className="t-checks">
        <Rows
          rows={[
            [
              'Your facts',
              d.facts.length ? (
                <>
                  {d.facts.length} used, all in your profile. They are underlined.
                  {sources.length ? <small>From {sources.join('; ').replace(/Your /g, 'your ')}.</small> : null}
                </>
              ) : d.kind === 'follow_up' ? (
                'None needed: it only follows up.'
              ) : (
                <span className="hot">None used yet.</span>
              ),
            ],
            ['Their side', usedSignals.length ? `${usedSignals.length} signal${usedSignals.length === 1 ? '' : 's'} quoted, ${usedSignals.length === 1 ? 'with its' : 'each with a'} source.` : 'No signal quoted.'],
            [
              'Writing rules',
              d.problems.length ? (
                <span className="hot">{d.problems.join(' ')}</span>
              ) : (
                `Passes. ${d.words} words, under ${f.rules.maxWords}; no banned phrases, no dashes.`
              ),
            ],
            ['Follow-up', d.kind === 'first' ? `Suggested on ${shortDay(new Date(Date.now() + l.followUp.days * 86_400_000).toISOString())} if there is no reply. You send that one too.` : 'The one follow-up. Nothing more is suggested after it.'],
          ]}
        />
      </div>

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

      <div className="t-final t-lead-send">
        <Btn variant="primary" busy={send.isPending} disabled={!sendable} onClick={() => send.mutate()}>
          Send from your mailbox
        </Btn>
        <SkipButton lead={l} onDone={close} />
      </div>
      <div className="t-lead-foot">
        <SentMeter sent={f.sentToday} cap={f.cap} />
        <NotThisCompany lead={l} onDone={close} />
      </div>
      <p className="t-fine">
        {!f.mailbox.connected ? (
          <>
            No mailbox is connected, so it cannot be sent yet. <a href="#/settings">Connect one in Settings, Email</a>.{' '}
          </>
        ) : full ? (
          `Today's ${f.cap} are sent; this one can go tomorrow. `
        ) : null}
        Nothing is sent until you press Send. Replies land in Inbox. "Not this company" stops Tally suggesting {l.company} again.
      </p>
    </>
  );
}

function EmailTab({ f, close }: { f: LeadFile; close: () => void }) {
  const toast = useToast();
  const refresh = useRefresh();
  const l = f.lead;
  const write = useMutation({
    mutationFn: () => post(l.bucket === 'followup' ? `/api/leads/${l.id}/follow-up` : `/api/leads/${l.id}/draft`, {}),
    onSuccess: () => (refresh(), toast.success('Written. Read it before you send it.')),
    onError: toast.error,
  });
  const sentMail = f.emails.filter((e) => e.status === 'sent' || e.status === 'sending');
  return (
    <div className="t-lead-email">
      <Rows
        rows={[
          [
            'To',
            l.contact.email ? (
              <>
                {l.contact.name ?? 'Their team'}, {l.contact.email}
                <small>
                  A public address, printed{' '}
                  {l.contact.url ? (
                    <>
                      on{' '}
                      <a href={l.contact.url} target="_blank" rel="noopener noreferrer">
                        {l.contact.where ?? 'their site'}
                      </a>
                    </>
                  ) : (
                    (l.contact.where ?? 'in their posting')
                  )}
                  . Never guessed.
                </small>
              </>
            ) : (
              <span>No public address yet. Tally never guesses one.</span>
            ),
          ],
          ['From', f.mailbox.from ? `Your mailbox, ${f.mailbox.from}` : <a href="#/settings">Connect your mailbox in Settings, Email</a>],
        ]}
      />
      {f.draft ? (
        <Draft key={f.draft.id} f={f} d={f.draft} close={close} />
      ) : l.bucket === 'replied' ? (
        <p className="t-calm t-lead-gap">
          {l.company} replied {shortDay(l.reply.at)}. <a href="#/inbox">Read it in Inbox</a>.
        </p>
      ) : l.bucket === 'followup' ? (
        <div className="t-lead-gap">
          <p className="t-calm">No reply in {l.followUp.days} days. One short follow-up is suggested, as a draft you read and send.</p>
          <Btn variant="primary" busy={write.isPending} onClick={() => write.mutate()} style={{ marginTop: 12 }}>
            Write the follow-up
          </Btn>
        </div>
      ) : l.bucket === 'new' && l.contact.email ? (
        <div className="t-lead-gap">
          <p className="t-calm">The draft is written in the background, within your campaign's hours and its daily limit.</p>
          <Btn busy={write.isPending} onClick={() => write.mutate()} style={{ marginTop: 12 }}>
            Write it now
          </Btn>
        </div>
      ) : l.bucket === 'new' ? (
        <p className="t-calm t-lead-gap">There is no one to write to until {l.company} prints a public address.</p>
      ) : null}
      {sentMail.length ? (
        <section className="t-lead-sent">
          {[...sentMail].reverse().map((e) => (
            <div key={e.id}>
              <h3>
                {e.kind === 'first' ? 'Sent' : 'Follow-up sent'} <span>{stamp(e.sentAt)}</span>
              </h3>
              <div className="t-doc">
                <div className="t-doc-subject">
                  Subject <b>{e.subject}</b>
                </div>
                <Underlined text={e.body} facts={e.facts} />
              </div>
            </div>
          ))}
        </section>
      ) : null}
    </div>
  );
}

function HistoryTab({ f }: { f: LeadFile }) {
  return (
    <ul className="t-log">
      {[...f.history].reverse().map((h, i) => (
        <li key={i}>
          <time className="t-fig" dateTime={h.at}>
            {stamp(h.at)}
          </time>
          {h.text}
        </li>
      ))}
    </ul>
  );
}

export function LeadPanel({ id, tab, position }: { id: string; tab: LeadTab; position?: string | null }) {
  const { data: f, isLoading } = useQuery({ queryKey: ['leads', 'one', id], queryFn: () => api<LeadFile>(`/api/leads/${id}`) });
  const close = () => {
    setParam('tab', null);
    setParam('lead', null);
  };
  const l = f?.lead;
  return (
    <Panel
      title={l?.company ?? 'Lead'}
      sub={l ? `${l.blurb ? `${l.blurb.charAt(0).toUpperCase()}${l.blurb.slice(1)}. ` : ''}A lead, found ${shortDay(l.foundAt)}.` : undefined}
      onClose={close}
      note={position}
      tabs={
        <LinkTabs
          label="Lead details"
          current={tab}
          items={[
            { id: 'why', label: 'Why them', href: tabHref('why'), count: f?.signals.length ?? null },
            { id: 'email', label: 'Email', href: tabHref('email') },
            { id: 'history', label: 'History', href: tabHref('history') },
          ]}
        />
      }
    >
      {isLoading ? (
        <div className="skeleton" style={{ height: 320 }} />
      ) : !f ? (
        <p className="t-calm">This lead is no longer here.</p>
      ) : tab === 'email' ? (
        <EmailTab f={f} close={close} />
      ) : tab === 'history' ? (
        <HistoryTab f={f} />
      ) : (
        <WhyTab f={f} close={close} />
      )}
    </Panel>
  );
}

/* ── The list ─────────────────────────────────────────────────────── */

const PAGE = 12;
const VIEWS: LeadView[] = ['all', 'new', 'draft', 'sent', 'followup', 'replied', 'skipped'];
const VIEW_LABEL: Record<LeadView, string> = { all: 'All', new: 'New', draft: 'Draft ready', sent: 'Sent', followup: 'Follow-up due', replied: 'Replied', skipped: 'Skipped' };

function rowHref(params: URLSearchParams, id: string, tab?: LeadTab) {
  const p = new URLSearchParams(params);
  p.set('sub', 'leads');
  p.set('lead', id);
  if (tab && tab !== 'why') p.set('tab', tab);
  else p.delete('tab');
  return `#/applications?${p.toString()}`;
}

/** The address of a lead's panel from anywhere (Today links here). */
export const leadHref = (id: string, tab?: LeadTab) => `#/applications?sub=leads&lead=${encodeURIComponent(id)}${tab && tab !== 'why' ? `&tab=${tab}` : ''}`;

function NotAFit() {
  const { data } = useQuery({ queryKey: ['leads', 'not-a-fit'], queryFn: () => api<{ companies: { company: string; reason: string; at: string }[] }>('/api/leads/not-a-fit') });
  if (!data) return <div className="skeleton" style={{ height: 240, marginTop: 12 }} />;
  if (!data.companies.length) return <p className="t-calm t-apps-empty">Nothing was left out on the last pass.</p>;
  return (
    <table className="t-table">
      <thead>
        <tr>
          <th>Company</th>
          <th>Why it was left out</th>
          <th className="r">Looked at</th>
        </tr>
      </thead>
      <tbody>
        {data.companies.map((c, i) => (
          <tr key={i}>
            <td className="t-lead-co">
              <b>{c.company}</b>
            </td>
            <td className="t-now">
              <small>{c.reason}</small>
            </td>
            <td className="r t-fig t-lead-found">{shortDay(c.at)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function Leads() {
  const [, params] = useRoute();
  const viewParam = params.get('f');
  const notAFit = viewParam === 'notafit';
  const view = (VIEWS.includes(viewParam as LeadView) ? viewParam : 'all') as LeadView;
  const campaign = params.get('campaign') ?? '';
  const lead = params.get('lead');
  const tab = (['email', 'history'].includes(params.get('tab') ?? '') ? params.get('tab') : 'why') as LeadTab;
  const [q, setQ] = useState(params.get('q') ?? '');
  const [limit, setLimit] = useState(PAGE);
  const campaigns = useCampaigns();

  useEffect(() => {
    const t = setTimeout(() => {
      if ((params.get('q') ?? '') !== q.trim()) setParam('q', q.trim() || null);
    }, 300);
    return () => clearTimeout(t);
  }, [q, params]);
  useEffect(() => setLimit(PAGE), [view, campaign, params.get('q')]);

  const query = new URLSearchParams({ view, limit: '500' });
  if (params.get('q')) query.set('q', params.get('q')!);
  if (campaign) query.set('campaignId', campaign);
  const { data, isError, refetch } = useQuery({
    queryKey: ['leads', 'list', query.toString()],
    queryFn: () => api<LeadList>(`/api/leads?${query}`),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });
  const rows = data?.rows ?? [];
  const shown = rows.slice(0, limit);
  const setView = (v: LeadView | 'notafit') => setParam('f', v === 'all' ? null : v);
  // "1 of 4 drafts" on a phone, when the open lead is one of the drafts.
  const drafts = rows.filter((r) => r.bucket === 'draft');
  const pos = lead ? drafts.findIndex((r) => r.id === lead) : -1;

  return (
    <div className={`t-apps t-leads ${lead ? 'has-panel' : ''}`}>
      <div className="t-apps-list">
        <header className="t-apps-top">
          <div>
            <h1>Leads</h1>
            <p>Companies that look like they are hiring people like you. Nothing is sent without your click.</p>
          </div>
          <div className="t-apps-acts">
            {data && !lead ? <SentMeter sent={data.sentToday} cap={data.cap} /> : null}
            <select className="select" value={campaign} onChange={(e) => setParam('campaign', e.target.value || null)} aria-label="Campaign">
              <option value="">All campaigns</option>
              {campaigns.data?.campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        </header>

        <div className="t-apps-bar">
          {notAFit ? (
            <button type="button" className="t-textbtn" onClick={() => setView('all')}>
              Back to leads
            </button>
          ) : (
            <Seg<LeadView> label="Show" value={view} onChange={setView} items={VIEWS.map((v) => ({ id: v, label: VIEW_LABEL[v], count: data?.counts[v] ?? null }))} />
          )}
          {notAFit ? null : <input className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search company" aria-label="Search company" />}
        </div>
        <div className="t-apps-under">
          <span>{notAFit ? 'Companies the last pass looked at and left out, each with the reason.' : 'Yours to act on first, then newest. Every reason names where it was found.'}</span>
          {!notAFit && data ? (
            <button type="button" className="t-textbtn" onClick={() => setView('notafit')}>
              Not a fit <span className="t-fig">{data.notAFit}</span>, with reasons
            </button>
          ) : null}
        </div>

        {notAFit ? (
          <NotAFit />
        ) : isError ? (
          <p className="t-calm">
            Leads could not be loaded.{' '}
            <button type="button" className="t-textbtn" onClick={() => refetch()}>
              Try again
            </button>
          </p>
        ) : !data ? (
          <div className="skeleton" style={{ height: 360, marginTop: 12 }} />
        ) : !rows.length ? (
          <p className="t-calm t-apps-empty">
            {params.get('q') || campaign
              ? 'Nothing matches. Clear the search or pick another campaign.'
              : view !== 'all'
                ? `No leads here.`
                : data.enabled
                  ? 'No leads yet. They appear as the campaign finds companies that look like they are hiring, each with its reasons.'
                  : 'Leads are off. Switch them on in a campaign\'s settings, under Leads, to find companies worth a short email.'}
          </p>
        ) : (
          <table className="t-table t-lead-table">
            <thead>
              <tr>
                <th>Company</th>
                <th>Why it fits</th>
                {lead ? null : <th className="t-lead-contact">Contact</th>}
                <th>Progress</th>
                <th>Now</th>
                {lead ? null : <th className="r t-lead-found">Found</th>}
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const now = leadNow(r);
                const p = leadProgress(r);
                const dim = r.bucket === 'skipped' || r.state === 'waiting';
                return (
                  <tr key={r.id} aria-selected={lead === r.id ? true : undefined} className={dim ? 'dim' : undefined}>
                    <td className="t-role t-lead-co">
                      <a href={rowHref(params, r.id)}>{r.company}</a>
                      <small>{r.blurb ? `${r.blurb.charAt(0).toUpperCase()}${r.blurb.slice(1)}` : r.domain ?? ''}</small>
                    </td>
                    <td className="t-lead-sig">
                      {r.top ? (
                        <>
                          <span>{r.top.title}</span>
                          <small>
                            {r.top.source === 'Careers board' ? 'Their careers board' : r.top.source === '"Who is hiring"' ? '"Who is hiring"' : r.top.source}, {shortDay(r.top.at)}
                          </small>
                        </>
                      ) : null}
                    </td>
                    {lead ? null : (
                      <td className="t-lead-contact">
                        <span>{r.contact.email ? (r.contact.name ?? 'Their team') : 'None found'}</span>
                        <small>{contactShort(r)}</small>
                      </td>
                    )}
                    <td className="t-progress">
                      <Steps done={p.done} held={p.held} names={LEAD_STEPS} />
                    </td>
                    <td className="t-now">
                      <small className={now.hot ? 'hot' : undefined}>{now.text}</small>
                    </td>
                    {lead ? null : <td className="r t-fig t-lead-found">{shortDay(r.foundAt)}</td>}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {!notAFit && rows.length > shown.length ? (
          <button type="button" className="btn sm t-more" onClick={() => setLimit((n) => n + PAGE * 4)}>
            Show {Math.min(rows.length - shown.length, PAGE * 4)} more
          </button>
        ) : null}
      </div>
      {lead ? <LeadPanel key={lead} id={lead} tab={tab} position={pos >= 0 ? `${pos + 1} of ${drafts.length} drafts` : null} /> : null}
    </div>
  );
}

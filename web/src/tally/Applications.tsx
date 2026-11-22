import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api, type AppTable, type AppTableRow, type AppTableView } from '../api';
import { setParam, useRoute } from '../App';
import { clock } from '../kit';
import { CLASS_LABEL } from '../pages/Inbox';
import { useCampaigns } from '../pages/Campaigns';
import { StagesBoard } from '../pages/StagesBoard';
import { Seg, Steps, stepsDone, timeLeft } from './components';
import { JobPanel, type PanelTab } from './JobPanel';
import { useCareerOpsOn } from './CareerOps';
import './applications.css';

/* Applications: one table of every job that passed the checks. docs/build/TALLY-PLAN.md, section 5. */

const PAGE = 100;

/** Old Pipeline addresses (?state=, ?view=) map onto the new filters. */
function viewFrom(params: URLSearchParams): AppTableView {
  const f = params.get('f');
  if (f === 'needs' || f === 'sent' || f === 'skipped' || f === 'auto' || f === 'hand') return f;
  const s = params.get('state');
  if (s === 'needs_you') return 'needs';
  if (s === 'submitted') return 'sent';
  if (s === 'skipped') return 'skipped';
  return 'all';
}

const whenSent = (iso: string) => {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return clock(iso);
  if (d.toDateString() === y.toDateString()) return 'yesterday';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

/** The row's state in words, and whether it waits on the owner. */
export function nowWords(r: AppTableRow): { text: string; hot?: boolean } {
  const a = r.application;
  if (r.replyClass) return { text: `Replied: ${(CLASS_LABEL[r.replyClass] ?? r.replyClass).toLowerCase()}` };
  if (r.lane === 'hand' && r.state === 'needs_you') return { text: `Ready for you${r.deadline ? `. ${timeLeft(r.deadline)}` : ''}`, hot: true };
  if (r.state === 'needs_you' || (!r.state && a?.status === 'needs_you')) {
    if (r.openQuestion) return { text: 'Waiting on your answer', hot: true };
    if (/captcha/i.test(`${r.lastError ?? ''} ${a?.reason ?? ''}`)) return { text: 'CAPTCHA needs your click', hot: true };
    return { text: 'Waiting on you', hot: true };
  }
  if (r.state === 'submitted' || a?.status === 'sent') return { text: a?.sentAt ? `Sent ${whenSent(a.sentAt)}` : 'Sent' };
  if (r.state === 'rehearsed') return { text: 'Rehearsed, not sent' };
  if (r.state === 'failed') return { text: 'Failed, will try again' };
  if (r.state === 'selected') return { text: r.lane === 'hand' ? `Picked for you, being written${r.deadline ? `. ${timeLeft(r.deadline)}` : ''}` : 'Scored, next in line' };
  if (r.state === 'writing') return { text: 'Writing the letter' };
  if (r.state === 'filling') return { text: 'Filling the form' };
  if (r.state === 'verified') return { text: 'Form checked' };
  if (r.state === 'written') return { text: 'Written, waiting its turn' };
  if (a?.status === 'draft') return { text: 'Draft ready for you', hot: true };
  if (a?.status === 'approved') return { text: 'Approved, ready to send' };
  return { text: r.state ?? a?.status ?? '' };
}

function progress(r: AppTableRow): { done: number; held: boolean } {
  if (r.replyClass) return { done: 5, held: false };
  if (r.state) return { done: stepsDone(r.state), held: r.state === 'needs_you' };
  const s = r.application?.status;
  if (s === 'sent') return { done: 4, held: false };
  return { done: s ? 3 : 2, held: s === 'draft' || s === 'needs_you' };
}

/** The address of a row's panel, keeping the filters. */
function rowHref(params: URLSearchParams, jobId: string) {
  const p = new URLSearchParams(params);
  p.set('job', jobId);
  return `#/applications?${p.toString()}`;
}

export default function Applications() {
  const [, params] = useRoute();
  const view = viewFrom(params);
  const board = params.get('show') === 'board' || params.get('view') === 'stages';
  const campaign = params.get('campaign') ?? '';
  const job = params.get('job');
  const tab = (['letter', 'apply', 'deep', 'form', 'history'].includes(params.get('tab') ?? '') ? params.get('tab') : 'why') as PanelTab;
  // The Deep review column is career-ops's: shown only while that integration is on.
  const deep = useCareerOpsOn();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [limit, setLimit] = useState(PAGE);
  const campaigns = useCampaigns();

  // Search as you type, a moment after the last key.
  useEffect(() => {
    const t = setTimeout(() => {
      if ((params.get('q') ?? '') !== q.trim()) setParam('q', q.trim() || null);
    }, 300);
    return () => clearTimeout(t);
  }, [q, params]);
  useEffect(() => setLimit(PAGE), [view, campaign, params.get('q')]);

  const query = new URLSearchParams({ view, limit: String(limit) });
  if (params.get('q')) query.set('q', params.get('q')!);
  if (campaign) query.set('campaignId', campaign);
  const { data, isError, refetch } = useQuery({
    queryKey: ['applications', 'table', query.toString()],
    queryFn: () => api<AppTable>(`/api/applications/table?${query}`),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
    enabled: !board,
  });
  const counts = data?.counts;
  const rows = data?.rows ?? [];
  // The lane filters and column appear once a campaign uses lanes (or a job is already in one).
  const lanes = !!counts?.hand || !!campaigns.data?.campaigns.some((c) => c.status !== 'ended' && (c.config.byHandFrom ?? 'off') !== 'off');
  const total = counts?.[view] ?? 0;
  const setView = (v: AppTableView) => {
    setParam('state', null);
    setParam('f', v === 'all' ? null : v);
  };

  return (
    <div className={`t-apps ${job ? 'has-panel' : ''}`}>
      <div className="t-apps-list">
        <header className="t-apps-top">
          <div>
            <h1>Applications</h1>
            <p>{view === 'skipped' ? 'Jobs set aside, each with the reason.' : 'Every job that passed the checks, in one list.'}</p>
          </div>
          <div className="t-apps-acts">
            <select className="select" value={campaign} onChange={(e) => setParam('campaign', e.target.value || null)} aria-label="Campaign">
              <option value="">All campaigns</option>
              {campaigns.data?.campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
              <option value="none">Outside campaigns</option>
            </select>
            <Seg<'table' | 'board'>
              size="sm"
              label="Layout"
              value={board ? 'board' : 'table'}
              onChange={(v) => {
                setParam('view', null);
                setParam('show', v === 'board' ? 'board' : null);
              }}
              items={[
                { id: 'table', label: 'Table' },
                { id: 'board', label: 'Board' },
              ]}
            />
          </div>
        </header>

        {board ? (
          <StagesBoard />
        ) : (
          <>
            <div className="t-apps-bar">
              {view === 'skipped' ? (
                <button type="button" className="t-textbtn" onClick={() => setView('all')}>
                  Back to applications
                </button>
              ) : (
                <Seg<AppTableView>
                  label="Show"
                  value={view}
                  onChange={setView}
                  items={[
                    { id: 'all', label: 'All', count: counts?.all ?? null },
                    ...(lanes
                      ? [
                          { id: 'auto' as const, label: 'Applies itself', count: counts?.auto ?? null },
                          { id: 'hand' as const, label: 'By hand', count: counts?.hand ?? null },
                        ]
                      : []),
                    { id: 'needs', label: 'Needs you', count: counts?.needs ?? null },
                    { id: 'sent', label: 'Sent', count: counts?.sent ?? null },
                  ]}
                />
              )}
              <input className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search role or company" aria-label="Search role or company" />
            </div>
            <div className="t-apps-under">
              <span>{view === 'skipped' ? 'Newest first.' : 'Newest first. Match is out of 100.'}</span>
              {view !== 'skipped' && counts ? (
                <button type="button" className="t-textbtn" onClick={() => setView('skipped')}>
                  Skipped <span className="t-fig">{counts.skipped.toLocaleString()}</span>, with reasons
                </button>
              ) : null}
            </div>

            {isError ? (
              <p className="t-calm">
                The list could not be loaded.{' '}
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
                  : view === 'needs'
                    ? 'Nothing needs you.'
                    : view === 'sent'
                      ? 'Nothing sent yet. Applications appear here as they go out.'
                      : view === 'hand'
                        ? 'No jobs by hand yet. The best-graded jobs a campaign picks land here, written and ready for you to send.'
                        : view === 'auto'
                          ? 'Nothing applying itself yet.'
                      : view === 'skipped'
                        ? 'Nothing set aside.'
                        : 'No applications yet. Start a campaign, and every job it picks shows up here with its full story.'}
              </p>
            ) : (
              <table className="t-table">
                <thead>
                  <tr>
                    <th>Role</th>
                    {view === 'skipped' ? null : <th>Progress</th>}
                    <th className="r">Match</th>
                    {deep && view !== 'skipped' ? <th className="r">Deep review</th> : null}
                    {lanes && view !== 'skipped' ? <th>Lane</th> : null}
                    <th>{view === 'skipped' ? 'Why it was set aside' : 'Now'}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const now = nowWords(r);
                    const p = progress(r);
                    return (
                      <tr key={r.jobId} aria-selected={job === r.jobId ? true : undefined}>
                        <td className="t-role">
                          <a href={rowHref(params, r.jobId)}>{r.title}</a>
                          <small>
                            {r.company}, {r.remote ? 'Remote' : r.location || 'location not given'}
                          </small>
                        </td>
                        {view === 'skipped' ? null : (
                          <td className="t-progress">
                            <Steps done={p.done} held={p.held} />
                          </td>
                        )}
                        <td className="r t-num t-match">{r.score ?? ''}</td>
                        {deep && view !== 'skipped' ? (
                          <td className="r t-num" title={r.deepScore != null ? 'By career-ops, out of 5' : undefined}>
                            {r.deepScore != null ? `${r.deepScore.toFixed(1)}/5` : ''}
                          </td>
                        ) : null}
                        {lanes && view !== 'skipped' ? <td className="t-lane">{r.lane === 'hand' ? 'By hand' : r.lane === 'auto' ? 'Applies itself' : ''}</td> : null}
                        <td className="t-now">
                          <small className={now.hot && view !== 'skipped' ? 'hot' : undefined}>{view === 'skipped' ? (r.skipReason ?? 'No reason kept') : now.text}</small>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {rows.length < total ? (
              limit < 500 ? (
                <button type="button" className="t-textbtn t-more" onClick={() => setLimit((n) => Math.min(500, n + PAGE))}>
                  Show more ({(total - rows.length).toLocaleString()} left)
                </button>
              ) : (
                <p className="t-calm t-more">Showing the newest 500. Search to find the rest.</p>
              )
            ) : null}
          </>
        )}
      </div>
      {job ? <JobPanel key={job} jobId={job} tab={tab} /> : null}
    </div>
  );
}

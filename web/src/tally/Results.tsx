import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type ResultRow, type ResultsView } from '../api';
import { ago } from '../ui';
import { Seg } from './components';

/*
 * Part B5: Results, under Campaigns, Reports. Sent, replies and interviews by lane, source and grade: the evidence for
 * where the by-hand cut-off belongs. server/routes/results.ts.
 */

type Period = '30' | '90' | 'all';

const pct = (r: number | null) => (r === null ? '' : `${Math.round(r * 100)}%`);

function Table({ title, first, rows, replies }: { title: string; first: string; rows: ResultRow[]; replies: boolean }) {
  if (!rows.length) return null;
  return (
    <div className="t-results-block">
      <h3>{title}</h3>
      <table className="t-results">
        <thead>
          <tr>
            <th>{first}</th>
            <th className="r">Sent</th>
            {replies ? (
              <>
                <th className="r">Replies</th>
                <th className="r">Interviews</th>
                <th className="r">Reply rate</th>
              </>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>{r.label}</td>
              <td className="r t-fig">{r.sent}</td>
              {replies ? (
                <>
                  <td className="r t-fig">{r.replied}</td>
                  <td className="r t-fig">{r.interviews}</td>
                  <td className="r t-fig">{pct(r.replyRate)}</td>
                </>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Results({ campaignId }: { campaignId: string }) {
  const [period, setPeriod] = useState<Period>('90');
  const q = new URLSearchParams({ campaignId });
  if (period !== 'all') q.set('days', period);
  const { data, isError, refetch } = useQuery({ queryKey: ['results', campaignId, period], queryFn: () => api<ResultsView>(`/api/results?${q}`) });

  return (
    <section className="t-results-sec" aria-labelledby="results-h">
      <div className="t-results-head">
        <h2 id="results-h">Results</h2>
        <Seg<Period>
          size="sm"
          label="Period"
          value={period}
          onChange={setPeriod}
          items={[
            { id: '30', label: '30 days' },
            { id: '90', label: '90 days' },
            { id: 'all', label: 'All' },
          ]}
        />
      </div>
      {isError ? (
        <p className="t-calm">
          Results could not be loaded.{' '}
          <button type="button" className="t-textbtn" onClick={() => refetch()}>
            Try again
          </button>
        </p>
      ) : !data ? (
        <div className="skeleton" style={{ height: 160 }} />
      ) : !data.totals.sent ? (
        <p className="t-calm">Nothing sent in this period yet. Results appear here as applications go out.</p>
      ) : (
        <>
          <p className="t-fine">
            {data.totals.sent} sent
            {data.mailbox.connected ? `, ${data.totals.replied} replies, ${data.totals.interviews} interviews` : ''}. Split by lane, it shows whether the jobs you do by hand get more replies than the ones that apply
            themselves. Rates appear from {data.minForRate} applications sent.
          </p>
          {!data.mailbox.connected ? (
            <p className="t-results-note" role="status">
              Replies come from your mailbox, which is not connected, so only the sent counts here are real. <a href="#/settings?tab=email">Connect it under Settings, Email</a>.
            </p>
          ) : data.mailbox.lastPoll ? (
            <p className="t-fine">Mailbox last checked {ago(data.mailbox.lastPoll)}.</p>
          ) : null}
          <Table title="By lane" first="Lane" rows={data.byLane} replies={data.mailbox.connected} />
          <Table title="By grade" first="Grade" rows={data.byGrade} replies={data.mailbox.connected} />
          <Table title="By source" first="Source" rows={data.bySource} replies={data.mailbox.connected} />
        </>
      )}
    </section>
  );
}

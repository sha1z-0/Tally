import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, post, type JobFile, type Lane, type PasteView } from '../api';
import { Btn, useToast } from '../ui';
import { FillWithCareerOps } from './CareerOps';
import { Tag, timeLeft } from './components';

/*
 * The by-hand lane in the job panel (Part B2): the lane switch, and for a job ready for the owner, either the filled
 * form or the ready-to-paste view (CV, letter, answers with Copy buttons, the link), then "I've applied".
 */

const sentence = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

function useRefresh() {
  const qc = useQueryClient();
  return () => {
    for (const k of ['applications', 'pipeline', 'today', 'shell', 'paste']) qc.invalidateQueries({ queryKey: [k] });
  };
}

/** States a job can still change lanes in (server/campaign/lanes.ts). */
const SWITCHABLE = ['scored', 'selected', 'writing', 'written', 'rehearsed', 'failed', 'needs_you'];

/** "I'll do this one" / "Let it apply itself": one click, for any campaign job still in the queue. */
export function LaneSwitch({ file }: { file: JobFile }) {
  const toast = useToast();
  const refresh = useRefresh();
  const p = file.pipeline;
  const lane: Lane = p?.lane === 'hand' ? 'hand' : 'auto';
  const set = useMutation({
    mutationFn: (to: Lane) => post<{ lane: Lane; state: string }>(`/api/campaigns/jobs/${file.job.id}/lane`, { lane: to }),
    onSuccess: (r) => {
      toast.success(r.lane === 'hand' ? 'Moved to by hand. It will be written for you to send.' : 'It will apply itself.');
      refresh();
    },
    onError: toast.error,
  });
  if (!p?.campaignId || !SWITCHABLE.includes(p.state)) return null;
  return (
    <div className="t-lane-switch">
      <p>
        <b>{lane === 'hand' ? 'By hand.' : 'Applies itself.'}</b>{' '}
        {lane === 'hand' ? 'Written in full for you; the app never presses Submit.' : 'The app writes, fills and sends it.'}
      </p>
      <Btn size="sm" busy={set.isPending} onClick={() => set.mutate(lane === 'hand' ? 'auto' : 'hand')} data-testid="lane-switch">
        {lane === 'hand' ? 'Let it apply itself' : "I'll do this one"}
      </Btn>
    </div>
  );
}

function CopyBtn({ text, label }: { text: string; label: string }) {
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
          /* the browser refused; the text is on screen to select */
        }
      }}
    >
      {done ? 'Copied' : 'Copy'}
    </Btn>
  );
}

export function ApplyTab({ file }: { file: JobFile }) {
  const toast = useToast();
  const refresh = useRefresh();
  const app = file.applications[0];
  const paste = useQuery({ queryKey: ['paste', app?.id], queryFn: () => api<PasteView>(`/api/applications/${app!.id}/paste`), enabled: !!app });
  const finish = useMutation({
    mutationFn: () => post(`/api/applications/${app!.id}/finish`),
    onSuccess: () => toast.success('A browser window is open with the form filled in. Read it, submit it there, then press "I\'ve applied".'),
    onError: toast.error,
  });
  const mark = useMutation({ mutationFn: () => post(`/api/applications/${app!.id}/mark-applied`), onSuccess: () => (toast.success('Marked as applied.'), refresh()), onError: toast.error });
  const v = paste.data;
  const sent = file.pipeline?.state === 'submitted' || app?.status === 'sent';
  const ready = file.pipeline?.state === 'needs_you';

  return (
    <div className="t-apply">
      <LaneSwitch file={file} />
      {!app ? (
        <>
          <p className="t-calm">Nothing is written yet. It appears here as soon as the letter and CV are ready.</p>
          <FillWithCareerOps file={file} />
        </>
      ) : paste.isLoading ? (
        <div className="skeleton" style={{ height: 240 }} />
      ) : !v ? (
        <p className="t-calm">The application could not be loaded.</p>
      ) : (
        <>
          {sent ? (
            <p className="t-calm">You applied{app.sentAt ? ` on ${new Date(app.sentAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : ''}. Replies to it are matched in the Inbox.</p>
          ) : ready ? (
            <div className="t-handed">
              <p>
                <Tag tone="signal">Ready for you</Tag> {sentence(v.reason?.replace(/^Ready for you:\s*/, '') ?? 'Everything is written.')}
                {v.deadline ? ` ${timeLeft(v.deadline)}` : ''}
              </p>
              <div className="t-ask-actions">
                <Btn busy={mark.isPending} onClick={() => mark.mutate()} data-testid="applied">
                  I've applied
                </Btn>
                {app.channel === 'ats' ? (
                  <Btn variant="primary" busy={finish.isPending} onClick={() => finish.mutate()}>
                    Open the filled form
                  </Btn>
                ) : (
                  <a className="btn primary" href={v.applyUrl} target="_blank" rel="noopener noreferrer">
                    Open the site
                  </a>
                )}
              </div>
            </div>
          ) : null}

          <FillWithCareerOps file={file} />

          <section className="t-paste" aria-label="Ready to paste">
            <h3>Ready to paste</h3>
            <dl>
              <div>
                <dt>Apply at</dt>
                <dd>
                  <a href={v.applyUrl} target="_blank" rel="noopener noreferrer">
                    {v.applyUrl.replace(/^https?:\/\//, '').slice(0, 70)}
                  </a>
                </dd>
                <dd>
                  <CopyBtn text={v.applyUrl} label="the link" />
                </dd>
              </div>
              {v.applyEmail ? (
                <div>
                  <dt>Email</dt>
                  <dd>{v.applyEmail}</dd>
                  <dd>
                    <CopyBtn text={v.applyEmail} label="the email address" />
                  </dd>
                </div>
              ) : null}
              <div>
                <dt>CV</dt>
                <dd>
                  <a href={v.cvPdf}>Download the CV (PDF)</a>
                </dd>
                <dd />
              </div>
              {v.subject ? (
                <div>
                  <dt>Subject</dt>
                  <dd>{v.subject}</dd>
                  <dd>
                    <CopyBtn text={v.subject} label="the subject" />
                  </dd>
                </div>
              ) : null}
            </dl>
            {v.letter ? (
              <div className="t-paste-block">
                <div className="t-paste-head">
                  <b>Letter</b>
                  <CopyBtn text={v.letter} label="the letter" />
                </div>
                <p className="t-paste-text">{v.letter}</p>
              </div>
            ) : null}
            {v.styleNotes.length ? (
              <p className="t-paste-note">
                Kept for you to read, though it misses {v.styleNotes.length === 1 ? 'a style measure' : `${v.styleNotes.length} style measures`}:{' '}
                {v.styleNotes.map((n) => `${n.id.replace(/_/g, ' ')} (${n.value}, aim ${n.target})`).join('; ')}.
              </p>
            ) : null}
            {v.truthNotes.length ? <p className="t-paste-note">Check before you send: {v.truthNotes.join('; ')}.</p> : null}
            {v.answers.length ? (
              <>
                <h3>Answers</h3>
                <ul className="t-paste-answers">
                  {v.answers.map((a) => (
                    <li key={a.label}>
                      <div className="t-paste-head">
                        <b>{a.label}</b>
                        {a.yours ? null : <CopyBtn text={a.answer} label={a.label} />}
                      </div>
                      <p className="t-paste-text">{a.yours ? 'Answer this one yourself. The app never makes promises about how the application was written.' : a.answer}</p>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            <p className="t-paste-note">
              The aim is a letter that sounds like you and is true. Nothing here promises that a detector will not flag it, and the app never ticks a box saying no AI was used.
            </p>
          </section>
        </>
      )}
    </div>
  );
}

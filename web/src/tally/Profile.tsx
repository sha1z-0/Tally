import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, patch, post, put, type Profile, type ProfileFact } from '../api';
import { go, useRoute } from '../App';
import { plain } from '../kit';
import { Btn, ago, useToast } from '../ui';
import { AnswerBankEditor, GithubPreview, LearningListEditor, LinksEditor, VoiceBankEditor } from '../editors';
import { WritingRules } from './WritingRules';
import { CvUpload, ProfileBasics, SOURCE_LABEL } from '../pages/Profile';
import { LinkTabs, Rows } from './components';
import './profile.css';

/* Profile: what is known about the owner, and where each fact came from. docs/build/TALLY-PLAN.md, section 5. */

type Tab = 'facts' | 'details' | 'answers' | 'voice' | 'links' | 'skills';

interface SyncLast {
  finishedAt: string;
  added: number;
  deactivated: number;
  parts: Record<string, { ok?: boolean; added?: number; error?: string | null }>;
}

function FactsTab({ profile, file }: { profile: Profile | null; file: string | undefined }) {
  const toast = useToast();
  const qc = useQueryClient();
  const facts = useQuery({ queryKey: ['master', 'facts'], queryFn: () => api<{ facts: ProfileFact[]; kinds: string[] }>('/api/master/facts') });
  const sync = useQuery({ queryKey: ['master', 'sync'], queryFn: () => api<{ last: SyncLast | null; running: boolean }>('/api/master/sync') });
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState('skill');
  const [text, setText] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: ['master'] });
  const run = useMutation({ mutationFn: () => post<{ report: SyncLast }>('/api/master/sync', {}), onSuccess: (r) => (toast.success(`Refreshed: ${r.report.added} new facts.`), refresh()), onError: toast.error });
  const toggle = useMutation({ mutationFn: (f: ProfileFact) => patch(`/api/master/facts/${f.id}`, { active: !f.active }), onSuccess: refresh, onError: toast.error });
  const add = useMutation({ mutationFn: () => post('/api/master/facts', { kind, text: text.trim() }), onSuccess: () => (setText(''), setAdding(false), refresh()), onError: toast.error });
  const groups = new Map<string, ProfileFact[]>();
  for (const f of facts.data?.facts ?? []) groups.set(f.source, [...(groups.get(f.source) ?? []), f]);
  const last = sync.data?.last;
  const skills = profile?.skills ?? [];

  return (
    <>
      <div className="t-lock">
        <span>
          <b>Truth lock is on.</b> Letters, CVs and answers may only claim what is listed here. Anything else is cut before it is sent.
        </span>
        <Btn size="sm" onClick={() => setAdding((v) => !v)}>
          {adding ? 'Cancel' : 'Add a fact'}
        </Btn>
      </div>
      {adding ? (
        <form
          className="t-addfact"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim().length >= 3) add.mutate();
          }}
        >
          <select className="select" value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Kind of fact">
            {(facts.data?.kinds ?? ['skill']).map((k) => (
              <option key={k} value={k}>
                {plain(k)}
              </option>
            ))}
          </select>
          <input className="input" value={text} onChange={(e) => setText(e.target.value)} placeholder="Something true no source shows yet, in plain words" aria-label="The fact" autoFocus />
          <Btn type="submit" variant="primary" busy={add.isPending} disabled={text.trim().length < 3}>
            Add
          </Btn>
        </form>
      ) : null}

      <div className="t-profile-cols">
        <section>
          {facts.data && !facts.data.facts.length ? <p className="t-calm">No facts yet. Upload your CV and connect GitHub: every fact keeps its source, and nothing reaches a letter without one.</p> : null}
          {[...groups].map(([src, list]) => (
            <div className="t-group" key={src}>
              <h2>
                {SOURCE_LABEL[src as ProfileFact['source']] ?? src} <span>{list.filter((f) => f.active).length} in use</span>
              </h2>
              <ul className="t-facts">
                {list.map((f) => (
                  <li key={f.id} className={f.active ? undefined : 'off'}>
                    <span>
                      {f.text}
                      {f.sourceRef && /^https?:/.test(f.sourceRef) ? (
                        <>
                          {' '}
                          <a href={f.sourceRef} target="_blank" rel="noopener noreferrer">
                            source
                          </a>
                        </>
                      ) : null}
                    </span>
                    <small>{plain(f.kind)}</small>
                    <button type="button" className="t-textbtn" onClick={() => toggle.mutate(f)}>
                      {f.active ? 'Hide' : 'Use again'}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>

        <aside>
          <h2>CV file</h2>
          <div className="t-file">
            <i className="t-doc-icon" aria-hidden="true" />
            <div>
              <b>{file ?? 'No CV yet'}</b>
              <small>{profile ? `${facts.data?.facts.filter((f) => f.source === 'cv').length ?? 0} facts read from it.` : 'Upload one to build your profile.'}</small>
            </div>
          </div>
          <div className="t-cv-upload">
            <CvUpload hasProfile={!!profile} bare />
          </div>

          <h2>Daily refresh</h2>
          <p className="t-fine" style={{ marginTop: 0 }}>
            Every morning a new CV, your GitHub and your portfolio are read again. Facts that disappear from a source stop being used.
            {last ? ` Last run ${ago(last.finishedAt)}: ${last.added} added, ${last.deactivated} retired.` : ''}
          </p>
          <Btn size="sm" busy={run.isPending || sync.data?.running} onClick={() => run.mutate()}>
            Refresh now
          </Btn>

          {profile?.education.length ? (
            <>
              <h2>Education</h2>
              <Rows rows={profile.education.map((e) => [e.degree || e.school, [e.school !== e.degree ? e.school : '', [e.start, e.end].filter(Boolean).join(' to ')].filter(Boolean).join(', ')])} />
            </>
          ) : null}

          {skills.length ? (
            <>
              <h2>
                Skills from your CV <span className="t-dim">{skills.length}</span>
              </h2>
              <div className="t-skills">
                {skills.slice(0, 16).map((s) => (
                  <span key={s} className="t-tag">
                    {s}
                  </span>
                ))}
                {skills.length > 16 ? <span className="t-dim">and {skills.length - 16} more</span> : null}
              </div>
            </>
          ) : null}

          {profile?.languages.length ? (
            <>
              <h2>Languages</h2>
              <p className="t-fine" style={{ marginTop: 0 }}>
                {profile.languages.join(', ')}
              </p>
            </>
          ) : null}
        </aside>
      </div>
    </>
  );
}

export default function ProfilePage() {
  const [, params] = useRoute();
  const qc = useQueryClient();
  const raw = params.get('tab');
  // Old addresses: ?tab=basics, voice, answers, links, learning.
  const tab: Tab = raw === 'basics' ? 'details' : raw === 'learning' ? 'skills' : (['details', 'answers', 'voice', 'links', 'skills'].includes(raw ?? '') ? (raw as Tab) : 'facts');
  const { data } = useQuery({ queryKey: ['profile'], queryFn: () => api<{ profile: Profile | null; documents: { id: string; filename: string; created_at: string }[] }>('/api/profile') });
  const answers = useQuery({ queryKey: ['master', 'answers'], queryFn: () => api<{ answers: unknown[] }>('/api/master/answers') });
  const voice = useQuery({ queryKey: ['master', 'voice'], queryFn: () => api<{ items?: unknown[]; passages?: unknown[] }>('/api/master/voice') });
  const reopen = useMutation({ mutationFn: () => put('/api/onboarding', { current: 'cv', done: false }), onSuccess: () => (qc.invalidateQueries({ queryKey: ['onboarding'] }), go('welcome')) });
  const p = data?.profile ?? null;
  const href = (t: Tab) => (t === 'facts' ? '#/profile' : `#/profile?tab=${t}`);
  const voiceCount = voice.data ? (voice.data.items ?? voice.data.passages ?? []).length : null;

  return (
    <div className="t-profile">
      <header className="t-profile-top">
        <div>
          <h1>{p?.name || 'Your profile'}</h1>
          <p>{p?.headline || 'Upload your CV and everything here is built from it.'}</p>
        </div>
        <div className="t-ask-actions">
          <Btn variant="quiet" busy={reopen.isPending} onClick={() => reopen.mutate()}>
            Open the setup guide
          </Btn>
          <a className="btn" href={href('details')}>
            Edit details
          </a>
        </div>
      </header>
      <LinkTabs
        label="Profile"
        current={tab}
        items={[
          { id: 'facts', label: 'CV and facts', href: href('facts') },
          { id: 'answers', label: 'Answers', href: href('answers'), count: answers.data?.answers.length || null },
          { id: 'voice', label: 'Voice', href: href('voice'), count: voiceCount || null },
          { id: 'links', label: 'Links', href: href('links') },
          { id: 'skills', label: 'Skills', href: href('skills') },
          ...(tab === 'details' ? [{ id: 'details', label: 'Details', href: href('details') }] : []),
        ]}
      />
      <div className="t-profile-body">
        {tab === 'facts' ? <FactsTab profile={p} file={data?.documents[0]?.filename} /> : null}
        {tab === 'details' ? <ProfileBasics /> : null}
        {tab === 'answers' ? (
          <div className="t-narrow">
            <p className="t-fine" style={{ marginTop: 0 }}>
              Answers to the questions forms ask. A form gets the answer written here, word for word, or the job waits for you on Today.
            </p>
            <AnswerBankEditor withTest />
          </div>
        ) : null}
        {tab === 'voice' ? (
          <div className="t-narrow">
            <p className="t-fine" style={{ marginTop: 0 }}>
              Passages you wrote yourself. Letters borrow their rhythm and words, so they sound like you.
            </p>
            <VoiceBankEditor />
            <WritingRules />
          </div>
        ) : null}
        {tab === 'links' ? (
          <div className="t-profile-cols">
            <section>
              <h2>Links</h2>
              <LinksEditor />
            </section>
            <aside>
              <h2>GitHub</h2>
              <GithubPreview />
            </aside>
          </div>
        ) : null}
        {tab === 'skills' ? (
          <div className="t-narrow">
            <p className="t-fine" style={{ marginTop: 0 }}>
              What you are learning. The weekly gap report, built from the jobs you were set aside for, is under <a href="#/profile?sub=learning">Weekly gaps</a>.
            </p>
            <LearningListEditor />
          </div>
        ) : null}
      </div>
    </div>
  );
}

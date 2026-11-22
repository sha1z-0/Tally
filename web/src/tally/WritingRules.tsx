import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, post, put } from '../api';
import { Btn, Switch, useToast } from '../ui';

/*
 * The writing rulebook (Part B4), under Profile, Voice: the rules the writer and the style check use, in plain words.
 * The owner can switch a rule off, loosen a measure, ban a phrase, and accept or dismiss phrases learned from their
 * own edits. server/writer/rulesView.ts.
 */

interface Measure {
  key: string;
  value: number;
  default: number;
  min: number;
  max: number;
  step: number;
  unit: string;
}

interface RuleView {
  id: string;
  text: string;
  on: boolean;
  locked: boolean;
  measure?: Measure;
}

interface RulebookView {
  groups: { id: string; title: string; about: string; rules: RuleView[] }[];
  banned: { phrase: string; at: string; from: 'you' | 'your_edits' }[];
  suggested: { phrase: string; letters: number }[];
  limits: string[];
  sources: string;
}

export function WritingRules() {
  const toast = useToast();
  const qc = useQueryClient();
  const { data, isError, refetch } = useQuery({ queryKey: ['writing', 'rules'], queryFn: () => api<RulebookView>('/api/writing/rules') });
  const [phrase, setPhrase] = useState('');
  const set = (v: RulebookView) => qc.setQueryData(['writing', 'rules'], v);
  const save = useMutation({ mutationFn: (patch: Record<string, unknown>) => put<RulebookView>('/api/writing/rules', patch), onSuccess: set, onError: toast.error });
  const decide = useMutation({ mutationFn: (b: { phrase: string; accept: boolean }) => post<RulebookView>('/api/writing/rules/suggestions', b), onSuccess: set, onError: toast.error });

  if (isError)
    return (
      <p className="t-calm">
        The rules could not be loaded.{' '}
        <button type="button" className="t-textbtn" onClick={() => refetch()}>
          Try again
        </button>
      </p>
    );
  if (!data) return <div className="skeleton" style={{ height: 300 }} />;

  const all = data.groups.flatMap((g) => g.rules);
  const off = all.filter((r) => !r.on).map((r) => r.id);
  const toggle = (id: string, on: boolean) => save.mutate({ off: on ? off.filter((x) => x !== id) : [...off, id] });
  const banned = data.banned.map((b) => b.phrase);
  const addPhrase = () => {
    const p = phrase.trim();
    if (p.length < 2) return;
    save.mutate({ banned: [...banned, p] }, { onSuccess: (v) => (set(v), setPhrase('')) });
  };

  return (
    <section className="t-rules" aria-labelledby="writing-rules">
      <h2 id="writing-rules">Writing rules</h2>
      <p className="t-fine">The rules every letter is written and checked against. Change any of them; letters written from now on follow the change.</p>

      {data.groups.map((g) => (
        <div className="t-rule-group" key={g.id}>
          <h3>{g.title}</h3>
          <p className="t-fine">{g.about}</p>
          <ul className="t-rule-list">
            {g.rules.map((r) => (
              <li key={r.id} className={r.on ? undefined : 'off'}>
                <div>
                  <span>{r.text}</span>
                  {r.measure && r.on ? (
                    <label className="t-rule-measure">
                      <input
                        className="input"
                        type="number"
                        min={r.measure.min}
                        max={r.measure.max}
                        step={r.measure.step}
                        defaultValue={r.measure.value}
                        onBlur={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && v !== r.measure!.value) save.mutate({ loosen: { [r.measure!.key]: Math.min(r.measure!.max, Math.max(r.measure!.min, v)) } });
                        }}
                        aria-label={`${r.text} ${r.measure.unit}`}
                      />
                      <small>
                        {r.measure.unit}
                        {r.measure.value !== r.measure.default ? ` (usual: ${r.measure.default})` : ''}
                      </small>
                    </label>
                  ) : null}
                </div>
                {r.locked ? <small className="t-rule-locked">Always on</small> : <Switch label={r.text} checked={r.on} onChange={(v) => toggle(r.id, v)} />}
              </li>
            ))}
          </ul>
          {g.id === 'words' ? (
            <div className="t-banned">
              <h4>Phrases you banned</h4>
              {banned.length ? (
                <ul className="t-chips">
                  {data.banned.map((b) => (
                    <li key={b.phrase}>
                      <span>{b.phrase}</span>
                      <button type="button" aria-label={`Allow "${b.phrase}" again`} onClick={() => save.mutate({ banned: banned.filter((x) => x !== b.phrase) })}>
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="t-fine">None yet.</p>
              )}
              <form
                className="t-ban-add"
                onSubmit={(e) => {
                  e.preventDefault();
                  addPhrase();
                }}
              >
                <input className="input" value={phrase} onChange={(e) => setPhrase(e.target.value)} placeholder="A word or phrase never to use" aria-label="Phrase to ban" maxLength={80} />
                <Btn size="sm" type="submit" disabled={phrase.trim().length < 2} busy={save.isPending}>
                  Ban it
                </Btn>
              </form>
              {data.suggested.length ? (
                <>
                  <h4>Learned from your edits</h4>
                  <p className="t-fine">You took these out of two or more letters. Ban them so they are never written again?</p>
                  <ul className="t-suggest">
                    {data.suggested.map((s) => (
                      <li key={s.phrase}>
                        <span>
                          "{s.phrase}" <small>removed from {s.letters} letters</small>
                        </span>
                        <span className="t-ask-actions">
                          <Btn size="sm" variant="quiet" onClick={() => decide.mutate({ phrase: s.phrase, accept: false })}>
                            Keep using it
                          </Btn>
                          <Btn size="sm" onClick={() => decide.mutate({ phrase: s.phrase, accept: true })}>
                            Ban it
                          </Btn>
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
            </div>
          ) : null}
        </div>
      ))}

      <div className="t-rule-group">
        <h3>What these rules can and cannot do</h3>
        <ul className="t-plain">
          {data.limits.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
        <p className="t-fine">
          Letters you edit before they go out teach the writer: your final version joins the voice bank (marked "from an edit"; delete any you like), and phrases you keep removing are suggested above. The research behind the rules is
          listed in the project's {data.sources}.
        </p>
      </div>
    </section>
  );
}

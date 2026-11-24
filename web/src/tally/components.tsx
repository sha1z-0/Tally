import { useEffect, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { PipelineState } from '../api';

/* Tally building blocks. Styles live in tally.css; see docs/build/TALLY-PLAN.md, section 3. */

/** Four strokes crossed by one orange stroke. */
export function Logo({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={Math.round((size * 22) / 26)} viewBox="0 0 26 22" aria-hidden="true" stroke="currentColor" strokeWidth="2.4" strokeLinecap="square" fill="none">
      <path d="M4 3v16M9.5 3v16M15 3v16M20.5 3v16" />
      <path d="M1 17 24 5" stroke="var(--signal-fill)" />
    </svg>
  );
}

/* ── Steps ──────────────────────────────────────────────────────────── */

export const STEP_NAMES = ['Found', 'Scored', 'Written', 'Sent', 'Reply'] as const;

/** How many of the five steps a pipeline state has reached. */
export function stepsDone(state: PipelineState, replied = false): number {
  if (replied) return 5;
  switch (state) {
    case 'found':
    case 'filtered':
      return 1;
    case 'scored':
    case 'selected':
    case 'writing':
      return 2;
    case 'written':
    case 'filling':
    case 'verified':
      return 3;
    case 'submitted':
    case 'rehearsed':
      return 4;
    case 'needs_you':
      return 3;
    default:
      return 1;
  }
}

/** Five marks: done in ink, the held one in orange, the rest faint. Always paired with words nearby. */
export function Steps({ done, held = false, names = STEP_NAMES }: { done: number; held?: boolean; names?: readonly string[] }) {
  const reached = names.slice(0, done).join(', ').toLowerCase();
  const label = `${reached || 'nothing yet'}${held ? `; waiting on you at ${names[done]?.toLowerCase() ?? 'the end'}` : ''}`;
  return (
    <span className="t-steps" role="img" aria-label={`Progress: ${label}`}>
      {names.map((n, i) => (
        <i key={n} className={i < done ? 'd' : held && i === done ? 'h' : undefined} />
      ))}
    </span>
  );
}

/* ── Labels ─────────────────────────────────────────────────────────── */

/** Outlined label. `signal` is only for things that need the owner. */
export function Tag({ tone, children }: { tone?: 'signal' | 'strong'; children: ReactNode }) {
  return <span className={`t-tag ${tone ?? ''}`}>{children}</span>;
}

/* ── Segmented control ─────────────────────────────────────────────── */

export function Seg<T extends string>({
  items,
  value,
  onChange,
  size,
  label,
}: {
  items: { id: T; label: ReactNode; count?: number | null }[];
  value: T;
  onChange: (v: T) => void;
  size?: 'sm';
  label: string;
}) {
  return (
    <div className={`t-seg ${size ?? ''}`} role="radiogroup" aria-label={label}>
      {items.map((it) => (
        <button key={it.id} type="button" role="radio" aria-checked={value === it.id} className={value === it.id ? 'on' : undefined} onClick={() => onChange(it.id)}>
          {it.label}
          {it.count !== undefined && it.count !== null ? <span className="t-num">{it.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

/* ── Label and value lists ─────────────────────────────────────────── */

/** Label on the left, text on the right; for reasons, facts and review summaries. */
export function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="t-rows">
      {rows
        .filter(([, v]) => v !== null && v !== undefined && v !== '')
        .map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
    </dl>
  );
}

/** Label and figure, figure on the right; for money and counts. */
export function Figures({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="t-figs">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd className="t-num">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/* ── Tabs ───────────────────────────────────────────────────────────── */

/** Underlined tabs as links, so each tab has its own address. */
export function LinkTabs({ items, current, label }: { items: { id: string; label: string; href: string; count?: number | null }[]; current: string; label: string }) {
  return (
    <nav className="t-tabs" aria-label={label}>
      {items.map((it) => (
        <a key={it.id} href={it.href} aria-current={it.id === current ? 'page' : undefined}>
          {it.label}
          {it.count ? <span className="t-num">{it.count}</span> : null}
        </a>
      ))}
    </nav>
  );
}

/* ── Panel ──────────────────────────────────────────────────────────── */

/** Right-hand detail panel on a desk, a full screen on a phone. */
export function Panel({ title, sub, onClose, children, tabs, note }: { title: ReactNode; sub?: ReactNode; onClose: () => void; children: ReactNode; tabs?: ReactNode; note?: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <aside className="t-panel" aria-label={typeof title === 'string' ? title : 'Details'}>
      <header className="t-panel-head">
        <button type="button" className="t-panel-back" onClick={onClose}>
          Back
          {note ? <span className="t-panel-note">{note}</span> : null}
        </button>
        <div>
          <h2>{title}</h2>
          {sub ? <p>{sub}</p> : null}
        </div>
        <button type="button" className="t-panel-close" onClick={onClose} aria-label="Close">
          <X size={18} />
        </button>
      </header>
      {tabs}
      <div className="t-panel-body">{children}</div>
    </aside>
  );
}

/* ── The count strip ───────────────────────────────────────────────── */

export type Furthest = 'found' | 'scored' | 'picked' | 'written' | 'sent' | 'held';

export interface StripJob {
  jobId: string;
  title: string;
  company: string;
  foundAt: string;
  furthest: Furthest;
}

const STRIP_H: Record<Furthest, number> = { found: 22, scored: 46, picked: 62, written: 76, sent: 96, held: 96 };
const STRIP_W: Record<Furthest, number> = { found: 1.2, scored: 1.6, picked: 2, written: 2.4, sent: 3.4, held: 3.4 };
const STRIP_WORD: Record<Furthest, string> = { found: 'found', scored: 'scored', picked: 'picked', written: 'written', sent: 'sent', held: 'waiting on you' };

const hhmm = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** The strip's width in CSS pixels, so lines keep their drawn widths at every size. */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/**
 * One line per job found today, in the order found; taller means it got further.
 * The totals above it are the text alternative. Every line past "found" names its job on
 * hover and opens it on click; keyboard users get the same links as a list that appears on focus.
 */
export function CountStrip({
  jobs,
  totals,
  hrefFor,
  note,
}: {
  jobs: StripJob[];
  totals: { label: string; value: number; hot?: boolean }[];
  hrefFor: (job: StripJob) => string;
  note?: ReactNode;
}) {
  const [ref, measured] = useWidth<HTMLDivElement>();
  const W = measured || 1000;
  const phone = W < 600;
  const height = phone ? 64 : 96;
  const scale = height / 96;
  // Lines are drawn for a 1150px strip; narrower strips thin them, never below 60%.
  const thin = Math.max(0.6, Math.min(1, W / 1150));
  const n = jobs.length;
  const xOf = (i: number) => (n === 1 ? W / 2 : 2 + (i / (n - 1)) * (W - 6));
  // Five evenly spaced times, read from the jobs at those positions (lines are spaced by order, not by clock).
  // A burst of jobs found in the same minute would repeat a time; a repeat is left blank.
  const ticks = n > 1 ? [0, 0.25, 0.5, 0.75, 1].map((f) => hhmm(jobs[Math.round(f * (n - 1))].foundAt)).map((t, i, xs) => (i && xs[i - 1] === t ? '' : t)) : [];
  const tall = jobs.filter((j) => j.furthest !== 'found');
  return (
    <section className="t-count" aria-label="Jobs found today">
      <div className="t-count-head">
        {totals.map((t) => (
          <div key={t.label} className={t.hot ? 'hot' : undefined}>
            <b className="t-num">{t.value.toLocaleString()}</b>
            {t.label}
          </div>
        ))}
        <small>{note ?? 'One line per job found today. Taller means it got further.'}</small>
      </div>
      <div ref={ref}>
        {n ? (
          <svg viewBox={`0 0 ${W} ${height}`} width="100%" height={height} preserveAspectRatio="none" aria-hidden="true">
            {jobs.map((j, i) => {
              const h = STRIP_H[j.furthest] * scale;
              const w = STRIP_W[j.furthest] * thin;
              const fill = j.furthest === 'held' ? 'var(--signal-fill)' : j.furthest === 'found' ? 'var(--faint)' : 'var(--ink)';
              const rect = <rect x={(xOf(i) - w / 2).toFixed(2)} y={(height - h).toFixed(1)} width={w.toFixed(2)} height={h.toFixed(1)} fill={fill} />;
              if (j.furthest === 'found') return <g key={j.jobId}>{rect}</g>;
              // A wider, invisible hit area so a 2px line can still be pointed at.
              return (
                <a key={j.jobId} href={hrefFor(j)} tabIndex={-1} className="t-count-line">
                  <title>{`${j.title}, ${j.company}: ${STRIP_WORD[j.furthest]}, found ${hhmm(j.foundAt)}`}</title>
                  <rect x={(xOf(i) - 4).toFixed(2)} y={0} width={8} height={height} fill="transparent" />
                  {rect}
                </a>
              );
            })}
          </svg>
        ) : (
          <p className="t-count-empty">Nothing found yet today.</p>
        )}
      </div>
      {tall.length ? (
        <ul className="t-count-list" aria-label="Jobs that got past found">
          {tall.map((j) => (
            <li key={j.jobId}>
              <a href={hrefFor(j)}>
                {j.title}, {j.company}: {STRIP_WORD[j.furthest]}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
      {ticks.length ? (
        <div className="t-count-axis t-fig" aria-hidden="true">
          {ticks.map((t, i) => (
            <span key={i}>{t}</span>
          ))}
        </div>
      ) : null}
    </section>
  );
}

/** The by-hand clock in words: "31 hours left", "40 minutes left", "Time is up". */
export function timeLeft(deadline: string, now = Date.now()): string {
  const ms = Date.parse(deadline) - now;
  if (!Number.isFinite(ms) || ms <= 0) return 'Time is up.';
  const h = Math.floor(ms / 3_600_000);
  if (h >= 1) return `${h} hour${h === 1 ? '' : 's'} left.`;
  const m = Math.max(1, Math.round(ms / 60_000));
  return `${m} minute${m === 1 ? '' : 's'} left.`;
}

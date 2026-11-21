import { useEffect, type ReactNode } from 'react';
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
export function Steps({ done, held = false }: { done: number; held?: boolean }) {
  const reached = STEP_NAMES.slice(0, done).join(', ').toLowerCase();
  const label = `${reached || 'nothing yet'}${held ? `; waiting on you at ${STEP_NAMES[done]?.toLowerCase() ?? 'the end'}` : ''}`;
  return (
    <span className="t-steps" role="img" aria-label={`Progress: ${label}`}>
      {STEP_NAMES.map((n, i) => (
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
export function Panel({ title, sub, onClose, children, tabs }: { title: ReactNode; sub?: ReactNode; onClose: () => void; children: ReactNode; tabs?: ReactNode }) {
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

/**
 * One line per job found today, in time order; taller means it got further.
 * The totals above it are the text alternative; each tall line is a link that names its job.
 */
export function CountStrip({ jobs, totals, height = 96, hrefFor }: { jobs: StripJob[]; totals: { label: string; value: number; hot?: boolean }[]; height?: number; hrefFor?: (jobId: string) => string }) {
  const W = 1000;
  const scale = height / 96;
  const n = jobs.length;
  const hours = [...new Set(jobs.map((j) => new Date(j.foundAt).getHours()))];
  return (
    <section className="t-count" aria-label="Jobs found today">
      <div className="t-count-head">
        {totals.map((t) => (
          <div key={t.label} className={t.hot ? 'hot' : undefined}>
            <b className="t-num">{t.value}</b>
            {t.label}
          </div>
        ))}
        <small>One line per job found today. Taller means it got further.</small>
      </div>
      {n ? (
        <svg viewBox={`0 0 ${W} ${height}`} width="100%" height={height} preserveAspectRatio="none" aria-hidden="true">
          {jobs.map((j, i) => {
            const x = n === 1 ? W / 2 : 2 + (i / (n - 1)) * (W - 6);
            const h = STRIP_H[j.furthest] * scale;
            const fill = j.furthest === 'held' ? 'var(--signal-fill)' : j.furthest === 'found' ? 'var(--faint)' : 'var(--ink)';
            return <rect key={j.jobId} x={x.toFixed(1)} y={(height - h).toFixed(1)} width={STRIP_W[j.furthest]} height={h.toFixed(1)} fill={fill} />;
          })}
        </svg>
      ) : (
        <p className="t-count-empty">Nothing found yet today.</p>
      )}
      {hrefFor ? (
        <ul className="t-sr">
          {jobs
            .filter((j) => j.furthest !== 'found')
            .map((j) => (
              <li key={j.jobId}>
                <a href={hrefFor(j.jobId)}>
                  {j.title}, {j.company}: {STRIP_WORD[j.furthest]}
                </a>
              </li>
            ))}
        </ul>
      ) : null}
      {hours.length > 1 ? (
        <div className="t-count-axis t-num" aria-hidden="true">
          {hours.map((h) => (
            <span key={h}>{String(h).padStart(2, '0')}:00</span>
          ))}
        </div>
      ) : null}
    </section>
  );
}

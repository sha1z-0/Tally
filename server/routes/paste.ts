import type { FastifyInstance } from 'fastify';
import { get } from '../db.ts';
import { AppError } from '../errors.ts';
import { AUTHORSHIP } from '../forms/map.ts';
import { applyTarget } from '../match/reach.ts';
import { loadApplication } from '../services/applications.ts';
import { readNotes } from '../writer/packet.ts';
import { handDeadline } from '../campaign/lanes.ts';

/**
 * The by-hand lane's "ready to paste" view (Part B2): everything the owner needs to apply on a site the bot cannot open,
 * in the order a form asks for it. Read only; "I've applied" is the existing mark-applied route.
 */

export interface PasteAnswer {
  label: string;
  answer: string;
  /** A promise about how the application was written ("no AI used"): the app never answers it; the owner does. */
  yours: boolean;
}

export interface PasteView {
  applicationId: string;
  jobId: string;
  title: string;
  company: string;
  /** Where to apply: the employer's form when one was found, else the listing. */
  applyUrl: string;
  listingUrl: string;
  applyEmail: string | null;
  subject: string;
  letter: string;
  cvPdf: string;
  answers: PasteAnswer[];
  /** Style measures the letter missed (by-hand letters are kept and shown, never discarded). */
  styleNotes: { id: string; value: string; target: string }[];
  /** Claims the truth lock flagged. */
  truthNotes: string[];
  lane: 'auto' | 'hand' | null;
  /** When the by-hand clock runs out (B3); null when there is no clock. */
  deadline: string | null;
  status: string;
  reason: string | null;
}

/** Turn a short-answer key into words ("why_company" → "Why company"). */
const labelFor = (key: string) => {
  const t = key.replace(/[_-]+/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

export function pasteView(applicationId: string): PasteView {
  const a = loadApplication(applicationId) as ReturnType<typeof loadApplication> & { lane?: string | null };
  const job = get<{ title: string; company: string; url: string; apply_url_canonical: string | null; apply_email: string | null }>(
    'SELECT title, company, url, apply_url_canonical, apply_email FROM jobs WHERE id = ?',
    a.job_id,
  );
  if (!job) throw new AppError(404, 'NOT_FOUND', 'Job not found');
  const w = readNotes(a.notes).writer;
  const seen = new Set<string>();
  const answers: PasteAnswer[] = [];
  const add = (label: string, answer: string) => {
    const key = label.trim().toLowerCase();
    if (!label.trim() || !answer.trim() || seen.has(key)) return;
    seen.add(key);
    answers.push({ label: label.trim(), answer: AUTHORSHIP.test(label) ? '' : answer.trim(), yours: AUTHORSHIP.test(label) });
  };
  // What a filled form actually asked, first; then the written short answers it did not ask.
  try {
    for (const x of JSON.parse(a.answers || '[]') as { label: string; value: string }[]) add(x.label, x.value);
  } catch {
    /* no recorded fill */
  }
  for (const [k, v] of Object.entries(w?.shortAnswers ?? {})) add(labelFor(k), v);
  const lane = (get<{ lane: string | null }>('SELECT lane FROM pipeline WHERE job_id = ?', a.job_id)?.lane ?? a.lane ?? null) as PasteView['lane'];
  return {
    applicationId: a.id,
    jobId: a.job_id,
    title: job.title,
    company: job.company,
    applyUrl: applyTarget(job.url, job.apply_url_canonical),
    listingUrl: job.url,
    applyEmail: job.apply_email,
    subject: a.subject,
    letter: a.cover_letter,
    cvPdf: `/api/applications/${a.id}/cv.pdf?download=1`,
    answers,
    styleNotes: (w?.quality?.lint.checks ?? []).filter((c) => !c.pass).map((c) => ({ id: c.id, value: String(c.value), target: String(c.target) })),
    truthNotes: (w?.quality?.truth.issues ?? []).filter((i) => i.severity === 'high').map((i) => `${i.claim}: ${i.reason}`),
    lane,
    deadline: lane === 'hand' ? handDeadline(a.job_id) : null,
    status: a.status,
    reason: a.reason,
  };
}

export async function pasteRoutes(app: FastifyInstance) {
  app.get('/api/applications/:id/paste', async (req) => pasteView((req.params as { id: string }).id));
}

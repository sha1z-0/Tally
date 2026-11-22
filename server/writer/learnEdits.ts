import { all, get, now, run } from '../db.ts';
import { addVoice, deleteVoice, listVoice } from '../profile/voice.ts';
import { letterBody, wordCount } from './text.ts';
import { normPhrase, rulebook } from './rulebook.ts';

/**
 * Learning from the owner's edits (Part B4). When a letter the owner changed goes out:
 *   1. their final version becomes a voice-bank passage, marked "from an edit" (at most MAX_EDIT_PASSAGES are kept,
 *      oldest dropped; the owner can delete any of them like any other passage);
 *   2. the phrases they removed are counted, and a phrase removed from two different letters is suggested as a banned
 *      phrase for the owner to accept or dismiss. Nothing is banned without the owner saying so.
 */

export const MAX_EDIT_PASSAGES = 6;
const FROM_EDIT = 'from-edit';

const STOP = new Set(
  'a an the and or but if of to in on at for with by from as is are was were be been being am i me my we our you your it its this that these those he she they them their his her not no so do does did have has had will would can could should may might very just also than then there here what which who whom when where how all any some each into about over after before out up'.split(
    ' ',
  ),
);

const tokens = (text: string) => normPhrase(text).match(/[a-z][a-z']*/g) ?? [];

/**
 * Word n-grams (2 to 4 words) in `before` and not in `after`, keeping only phrases with a real word in them and none
 * that touch a name in `exclude` (the company, the role). All lengths are kept, so the same phrase removed from two
 * different sentences still matches; suggestedBans() keeps the longest.
 */
export function removedPhrases(before: string, after: string, exclude: string[] = []): string[] {
  const a = tokens(before);
  const afterText = ` ${tokens(after).join(' ')} `;
  const names = new Set(exclude.flatMap((x) => tokens(x)).filter((w) => !STOP.has(w)));
  const found = new Set<string>();
  for (let n = 4; n >= 2; n--) {
    for (let i = 0; i + n <= a.length; i++) {
      const gram = a.slice(i, i + n);
      if (gram.every((w) => STOP.has(w)) || gram.some((w) => names.has(w))) continue;
      if (n === 2 && (STOP.has(gram[0]) || STOP.has(gram[1]))) continue;
      const p = gram.join(' ');
      if (!afterText.includes(` ${p} `)) found.add(p);
    }
  }
  return [...found].slice(0, 200);
}

interface AppRow {
  id: string;
  job_id: string;
  cover_letter: string;
  variant_id: string | null;
}

export interface EditLesson {
  passageId: string | null;
  phrases: string[];
}

/** Learn from an application's letter if the owner edited it. Safe to call more than once. Never throws. */
export function learnFromEdit(applicationId: string): EditLesson {
  const out: EditLesson = { passageId: null, phrases: [] };
  try {
    const a = get<AppRow>('SELECT id, job_id, cover_letter, variant_id FROM applications WHERE id = ?', applicationId);
    if (!a?.variant_id || !a.cover_letter.trim()) return out;
    const original = get<{ text: string }>('SELECT text FROM letter_variants WHERE id = ?', a.variant_id)?.text;
    if (!original) return out;
    const before = letterBody(original);
    const after = letterBody(a.cover_letter);
    if (normPhrase(before) === normPhrase(after)) return out;
    const tag = `application:${a.id}`;
    const voice = listVoice();
    if (voice.some((v) => v.tags.includes(tag))) return out;
    const job = get<{ title: string; company: string }>('SELECT title, company FROM jobs WHERE id = ?', a.job_id);

    // 1. The final letter, in the owner's own words, joins the voice bank.
    if (wordCount(after) >= 60) {
      const p = addVoice({ prompt: `From your edit of the letter to ${job?.company ?? 'an employer'}${job?.title ? ` (${job.title})` : ''}`, text: after.slice(0, 6000), tags: [FROM_EDIT, tag] });
      out.passageId = p.id;
      const fromEdits = listVoice().filter((v) => v.tags.includes(FROM_EDIT));
      for (const old of fromEdits.slice(0, Math.max(0, fromEdits.length - MAX_EDIT_PASSAGES))) deleteVoice(old.id);
    }

    // 2. What they took out. Names of the company and the role are never "phrases"; nor is anything the owner wrote themselves.
    const own = voice.filter((v) => !v.tags.includes(FROM_EDIT)).map((v) => ` ${tokens(v.text).join(' ')} `);
    const phrases = removedPhrases(before, after, [job?.company ?? '', job?.title ?? '']).filter((p) => !own.some((t) => t.includes(` ${p} `)));
    const at = now();
    for (const p of phrases) run('INSERT OR IGNORE INTO edit_phrases (phrase, application_id, at) VALUES (?, ?, ?)', p, a.id, at);
    out.phrases = phrases;
  } catch {
    /* learning is a bonus: it never stops a letter going out */
  }
  return out;
}

/** Phrases the owner removed from two or more letters, not yet banned or dismissed: suggested bans. */
export function suggestedBans(): { phrase: string; letters: number }[] {
  const book = rulebook();
  const banned = new Set(book.banned.map((b) => normPhrase(b.phrase)));
  const dismissed = new Set(book.dismissed.map(normPhrase));
  const rows = all<{ phrase: string; n: number }>(
    'SELECT phrase, COUNT(DISTINCT application_id) AS n FROM edit_phrases GROUP BY phrase HAVING n >= 2 ORDER BY n DESC, LENGTH(phrase) DESC LIMIT 100',
  );
  const out: { phrase: string; letters: number }[] = [];
  for (const r of rows) {
    if (banned.has(r.phrase) || dismissed.has(r.phrase)) continue;
    if (out.some((o) => ` ${o.phrase} `.includes(` ${r.phrase} `) && o.letters >= r.n)) continue;
    out.push({ phrase: r.phrase, letters: r.n });
    if (out.length >= 20) break;
  }
  return out;
}

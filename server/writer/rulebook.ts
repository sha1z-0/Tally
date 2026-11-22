import { z } from 'zod/v4';
import { db, getSetting, setSetting } from '../db.ts';
import { AppError } from '../errors.ts';

/**
 * The writing rulebook (Part B4): the rules the writer and the style check use, in one place the owner can read and
 * change (Profile, Voice, "Writing rules"). The rules themselves live in code (humanizer.ts detects phrases and
 * structures, lint.ts measures the letter); this file holds the owner's changes to them:
 *   - rules switched off,
 *   - phrases the owner bans (detected like any other tell, and named in the letter prompt),
 *   - measures loosened,
 *   - phrases learned from the owner's edits, waiting to be accepted or dismissed (learnEdits.ts).
 * With nothing changed, every prompt and every check is exactly as before.
 *
 * The evidence behind the default rules is in docs/WRITING-RULES.md.
 */

/** Rules that guard against a broken letter, not a style: they cannot be switched off. */
export const LOCKED = new Set(['placeholder', 'length', 'specific_opening']);

export const LoosenSchema = z.object({
  /** Most dashes a letter may use (default 1). */
  emDashesMax: z.number().int().min(0).max(10).default(1),
  /** Sentence-length spread as a share of the owner's own (default 0.8). */
  burstinessFactor: z.number().min(0.3).max(1.2).default(0.8),
  /** How far vocabulary variety may drift from the owner's, as a share (default 0.15). */
  diversityTolerance: z.number().min(0.05).max(0.5).default(0.15),
  /** How far the contraction rate may drift, as a share of the owner's (default 0.5). */
  contractionTolerance: z.number().min(0.1).max(2).default(0.5),
});
export type Loosen = z.infer<typeof LoosenSchema>;

export const RulebookSchema = z.object({
  off: z.array(z.string().max(60)).max(80).default([]),
  banned: z.array(z.object({ phrase: z.string().trim().min(2).max(80), at: z.string(), from: z.enum(['you', 'your_edits']) })).max(200).default([]),
  loosen: LoosenSchema.default(LoosenSchema.parse({})),
  /** Learned suggestions the owner declined: never suggested again. */
  dismissed: z.array(z.string().max(80)).max(500).default([]),
});
export type Rulebook = z.infer<typeof RulebookSchema>;

export const DEFAULT_LOOSEN: Loosen = LoosenSchema.parse({});

export function rulebook(): Rulebook {
  const parsed = RulebookSchema.safeParse(getSetting('writing.rules', {}));
  return parsed.success ? parsed.data : RulebookSchema.parse({});
}

export const isOff = (id: string, book: Rulebook = rulebook()) => !LOCKED.has(id) && book.off.includes(id);

/** Lowercased, single-spaced: how phrases are compared. */
export const normPhrase = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();

export function saveRulebook(patch: { off?: string[]; banned?: string[]; loosen?: Partial<Loosen> }): Rulebook {
  const cur = rulebook();
  const now = new Date().toISOString();
  const keep = new Map(cur.banned.map((b) => [normPhrase(b.phrase), b]));
  const banned =
    patch.banned === undefined
      ? cur.banned
      : [...new Set(patch.banned.map(normPhrase).filter((p) => p.length >= 2))].map((p) => keep.get(p) ?? { phrase: p, at: now, from: 'you' as const });
  const offList = patch.off === undefined ? cur.off : [...new Set(patch.off)];
  const locked = offList.filter((id) => LOCKED.has(id));
  if (locked.length) throw new AppError(400, 'LOCKED_RULE', `These rules keep a letter from going out broken and stay on: ${locked.join(', ')}.`);
  const next = RulebookSchema.parse({ ...cur, off: offList, banned, loosen: { ...cur.loosen, ...(patch.loosen ?? {}) } });
  setSetting('writing.rules', next);
  return next;
}

/** Accept a learned phrase (it becomes banned) or dismiss it (never suggested again). */
export function decideSuggestion(phrase: string, accept: boolean): Rulebook {
  const p = normPhrase(phrase);
  const cur = rulebook();
  if (accept) {
    if (!cur.banned.some((b) => normPhrase(b.phrase) === p)) cur.banned.push({ phrase: p, at: new Date().toISOString(), from: 'your_edits' });
  } else if (!cur.dismissed.includes(p)) cur.dismissed.push(p);
  const next = RulebookSchema.parse(cur);
  setSetting('writing.rules', next);
  return next;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The owner's banned phrases as one detector, or null when there are none. */
export function bannedPattern(book: Rulebook = rulebook()): RegExp | null {
  if (!book.banned.length) return null;
  const alts = book.banned.map((b) => escapeRe(normPhrase(b.phrase)).replace(/ /g, '\\s+').replace(/'/g, "['’]"));
  return new RegExp(`(?<![A-Za-z])(?:${alts.join('|')})(?![A-Za-z])`, 'gi');
}

/**
 * The owner's rules for the letter prompts. Empty when nothing is set, so the prompts (and their cache) are unchanged.
 */
export function ownerRulesBlock(book: Rulebook = rulebook()): string {
  const lines: string[] = [];
  if (book.banned.length) lines.push(`Never use these phrases (the candidate banned them): ${book.banned.map((b) => `"${b.phrase}"`).join(', ')}.`);
  if (book.off.length) lines.push(`The candidate switched these style rules off, so they do not apply: ${book.off.join(', ')}.`);
  return lines.length ? `\n\nTHE CANDIDATE'S OWN RULES:\n${lines.join('\n')}` : '';
}

// Phrases removed in the owner's edits, one row per phrase per application (learnEdits.ts).
db.exec(`
  CREATE TABLE IF NOT EXISTS edit_phrases (
    phrase         TEXT NOT NULL,
    application_id TEXT NOT NULL,
    at             TEXT NOT NULL,
    PRIMARY KEY (phrase, application_id)
  );
`);

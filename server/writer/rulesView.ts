import type { FastifyInstance } from 'fastify';
import { z } from 'zod/v4';
import { body } from '../routes/util.ts';
import { HUMANIZER_RULES } from './humanizer.ts';
import { suggestedBans } from './learnEdits.ts';
import { DEFAULT_LOOSEN, decideSuggestion, LOCKED, rulebook, saveRulebook, type Loosen, type Rulebook } from './rulebook.ts';

/**
 * The rulebook as the owner reads it (Profile, Voice, "Writing rules"): every rule the writer and the style check use,
 * in plain words, grouped, with its on/off state and, for measures, how strict it is.
 *
 *   GET  /api/writing/rules                    the view
 *   PUT  /api/writing/rules                    { off?, banned?, loosen? }
 *   POST /api/writing/rules/suggestions        { phrase, accept }
 */

type GroupId = 'words' | 'structures' | 'sentences' | 'edges';

interface Measure {
  key: keyof Loosen;
  value: number;
  default: number;
  min: number;
  max: number;
  step: number;
  /** How the number reads, for example "at most 1 dash". */
  unit: string;
}

export interface RuleView {
  id: string;
  group: GroupId;
  text: string;
  on: boolean;
  locked: boolean;
  measure?: Measure;
}

export interface RulebookView {
  groups: { id: GroupId; title: string; about: string; rules: RuleView[] }[];
  banned: Rulebook['banned'];
  suggested: { phrase: string; letters: number }[];
  /** What the rules can and cannot do, said plainly in the interface. */
  limits: string[];
  sources: string;
}

const GROUP_OF: Record<string, GroupId> = {
  'significance-inflation': 'words',
  promotional: 'words',
  'vague-attribution': 'words',
  'ai-vocabulary': 'words',
  passionate: 'words',
  'hedging-stock': 'words',
  sycophancy: 'words',
  'copula-avoidance': 'structures',
  'ai-transitions': 'structures',
  'negative-parallelism': 'structures',
  markdown: 'structures',
  'title-case-heading': 'structures',
  placeholder: 'structures',
  'opener-writing-to': 'edges',
  'opener-excited': 'edges',
  'opener-stock': 'edges',
  'closer-stock': 'edges',
};

/** The style check's own rules, in plain words. */
const CHECKS: { id: string; group: GroupId; text: string; measure?: Omit<Measure, 'value' | 'default'> }[] = [
  { id: 'hedging-density', group: 'words', text: 'No more than two hedges ("perhaps", "I think", "might") in one letter.' },
  { id: 'rule_of_three', group: 'structures', text: 'No lists of three short items ("fast, reliable and scalable").' },
  { id: 'em_dashes', group: 'structures', text: 'Few dashes: use a comma, a full stop or brackets.', measure: { key: 'emDashesMax', min: 0, max: 10, step: 1, unit: 'dashes at most' } },
  { id: 'burstiness', group: 'sentences', text: 'Sentence lengths vary as much as yours do: short ones beside long ones.', measure: { key: 'burstinessFactor', min: 0.3, max: 1.2, step: 0.05, unit: '× your own spread, at least' } },
  { id: 'lexical_diversity', group: 'sentences', text: 'Vocabulary as varied as yours, no more and no less.', measure: { key: 'diversityTolerance', min: 0.05, max: 0.5, step: 0.05, unit: 'drift from yours allowed' } },
  { id: 'contractions', group: 'sentences', text: "Contractions (I'm, don't) about as often as you use them.", measure: { key: 'contractionTolerance', min: 0.1, max: 2, step: 0.1, unit: 'drift from yours allowed' } },
  { id: 'nominalizations', group: 'sentences', text: 'Verbs over "-tion" and "-ment" nouns: "we decided", not "the decision was made".' },
  { id: 'voice_adaptation', group: 'sentences', text: 'Built from your own voice-bank passages: at least two are measurably reused.' },
  { id: 'length', group: 'sentences', text: 'Between 180 and 280 words.' },
  { id: 'specific_opening', group: 'edges', text: 'The first sentence names the company, the role or something specific about them.' },
  { id: 'closing_summary', group: 'edges', text: 'The last paragraph asks for something concrete instead of restating the letter.' },
];

const GROUPS: { id: GroupId; title: string; about: string }[] = [
  { id: 'words', title: 'Words and phrases never used', about: 'Stock words and phrases that make a letter read as generated. Add your own below.' },
  { id: 'structures', title: 'Structures to avoid', about: 'Sentence shapes and formatting that give machine writing away.' },
  { id: 'sentences', title: 'How sentences should vary', about: 'Measured against your own writing in the voice bank, not a fixed ideal.' },
  { id: 'edges', title: 'What an opening and a closing may do', about: 'The first and last lines are the ones a hiring manager reads most closely.' },
];

export function rulebookView(): RulebookView {
  const book = rulebook();
  const rules: RuleView[] = [];
  for (const r of HUMANIZER_RULES) {
    const group = GROUP_OF[r.id] ?? 'words';
    rules.push({ id: r.id, group, text: r.description, on: !book.off.includes(r.id) || LOCKED.has(r.id), locked: LOCKED.has(r.id) });
  }
  for (const c of CHECKS) {
    const measure = c.measure ? { ...c.measure, value: book.loosen[c.measure.key], default: DEFAULT_LOOSEN[c.measure.key] } : undefined;
    rules.push({ id: c.id, group: c.group, text: c.text, on: !book.off.includes(c.id) || LOCKED.has(c.id), locked: LOCKED.has(c.id), ...(measure ? { measure } : {}) });
  }
  return {
    groups: GROUPS.map((g) => ({ ...g, rules: rules.filter((r) => r.group === g.id) })),
    banned: book.banned,
    suggested: suggestedBans(),
    limits: [
      'The aim is a letter that sounds like you and is true. No setting here promises that an AI detector will not flag it; detectors are unreliable either way.',
      'A form that asks you to confirm no AI was used is never answered by the app. In the by-hand lane you answer it yourself.',
      'Switching a rule off affects letters written from now on. The truth lock (every claim checked against your own facts) cannot be switched off.',
    ],
    sources: 'docs/WRITING-RULES.md',
  };
}

const Patch = z.object({
  off: z.array(z.string().max(60)).max(80).optional(),
  banned: z.array(z.string().trim().min(2).max(80)).max(200).optional(),
  loosen: z
    .object({
      emDashesMax: z.number().int().min(0).max(10),
      burstinessFactor: z.number().min(0.3).max(1.2),
      diversityTolerance: z.number().min(0.05).max(0.5),
      contractionTolerance: z.number().min(0.1).max(2),
    })
    .partial()
    .optional(),
});

export async function rulebookRoutes(app: FastifyInstance) {
  app.get('/api/writing/rules', async () => rulebookView());
  app.put('/api/writing/rules', async (req) => {
    saveRulebook(body(Patch, req.body));
    return rulebookView();
  });
  app.post('/api/writing/rules/suggestions', async (req) => {
    const b = body(z.object({ phrase: z.string().trim().min(2).max(80), accept: z.boolean() }), req.body);
    decideSuggestion(b.phrase, b.accept);
    return rulebookView();
  });
}

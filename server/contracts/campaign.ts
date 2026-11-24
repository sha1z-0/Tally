import { z } from 'zod/v4';
import { CATEGORIES } from '../sources/types.ts';
import { StretchLevel } from './match.ts';

/** Campaigns and the per-job pipeline state machine. */

export const CampaignStatus = z.enum(['draft', 'active', 'paused', 'ended']);
export type CampaignStatus = z.infer<typeof CampaignStatus>;

export const ByHandFrom = z.enum(['S', 'A', 'B', 'off']);
export type ByHandFrom = z.infer<typeof ByHandFrom>;
export const Lane = z.enum(['auto', 'hand']);
export type Lane = z.infer<typeof Lane>;

/** Which kinds of "why them" signal make a company a lead. */
export const LEAD_SIGNAL_KINDS = ['roles_growth', 'news', 'yc', 'hn', 'field_roles'] as const;
export const LeadSignalKind = z.enum(LEAD_SIGNAL_KINDS);
export type LeadSignalKind = z.infer<typeof LeadSignalKind>;

const LEAD_SIGNALS_DEFAULT = { roles_growth: true, news: true, yc: true, hn: true, field_roles: false };

export const LeadsConfigSchema = z.object({
  enabled: z.boolean().default(false),
  /** Lead emails a day, counted apart from applications. */
  perDay: z.number().int().min(0).max(50).default(10),
  /** A follow-up draft is suggested this many days after sending when there is no reply. */
  followUpDays: z.number().int().min(1).max(60).default(7),
  signals: z
    .object({ roles_growth: z.boolean().default(true), news: z.boolean().default(true), yc: z.boolean().default(true), hn: z.boolean().default(true), field_roles: z.boolean().default(false) })
    .default(LEAD_SIGNALS_DEFAULT),
});
export type LeadsConfig = z.infer<typeof LeadsConfigSchema>;
export const DEFAULT_LEADS: LeadsConfig = { enabled: false, perDay: 10, followUpDays: 7, signals: LEAD_SIGNALS_DEFAULT };

export const CampaignConfigSchema = z.object({
  startsAt: z.string(),
  endsAt: z.string(),
  roles: z.array(z.string().max(120)).max(40),
  categories: z.array(z.enum(CATEGORIES)).max(7),
  locations: z.array(z.string().max(120)).max(40),
  remoteOnly: z.boolean(),
  stretchLevel: StretchLevel,
  minScore: z.number().min(0).max(100),
  dailyCap: z.number().int().min(0).max(200),
  companyCooldownDays: z.number().int().min(0).max(365),
  activeHours: z.object({
    tz: z.string(),
    /** "HH:MM", local to tz. */
    start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  }),
  pacingMinutes: z.object({ min: z.number().min(0), max: z.number().min(0) }),
  budgetUsd: z.number().min(0),
  /** First N days rehearse (fill and verify, never submit), then go live automatically. */
  dryRunDays: z.number().int().min(0).max(60),
  channels: z.object({ email: z.boolean(), forms: z.boolean(), agent: z.boolean() }),
  /** Per-connector enable overrides, keyed by connector id. */
  sources: z.record(z.string(), z.boolean()),
  maxAgeDays: z.number().int().min(1).max(60).default(14),
  followUpDays: z.number().int().min(0).max(60).default(7),
  onUnknownQuestion: z.enum(['skip', 'needs_you']).default('skip'),
  scoutEveryHours: z.number().min(1).max(24).default(3),
  /**
   * volume: one letter, no critic, one CV per role reused across jobs; built for applying in bulk.
   * quality: two letter drafts, a recruiter critic (bar 5/10) and one revision; for the jobs you care most about.
   */
  writingMode: z.enum(['volume', 'quality']).default('volume'),
  /**
   * Lanes by grade. Jobs graded at or above this go to the owner "by hand": written in quality mode, the form filled
   * but never submitted. 'off' keeps the old behaviour (every pick applies itself); campaigns saved before lanes existed
   * read as 'off', and new campaigns start at 'A' (createCampaign).
   */
  byHandFrom: ByHandFrom.default('off'),
  /** Hours a by-hand job waits for the owner before it falls back (0: it waits until the owner acts). */
  byHandHours: z.number().int().min(0).max(336).default(48),
  /**
   * Leads: cold emails to companies that look like they are hiring people like the owner. Off unless the owner turns
   * it on (campaigns saved before leads existed read as off). Drafts wait for the owner's Send; nothing goes out by itself.
   */
  leads: LeadsConfigSchema.default(DEFAULT_LEADS),
});
export type CampaignConfig = z.infer<typeof CampaignConfigSchema>;

export const CampaignSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: CampaignStatus,
  startsAt: z.string(),
  endsAt: z.string(),
  config: CampaignConfigSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Campaign = z.infer<typeof CampaignSchema>;

export const PIPELINE_STATES = [
  'found',
  'filtered',
  'scored',
  'selected',
  'writing',
  'written',
  'filling',
  'verified',
  'submitted',
  'rehearsed',
  'skipped',
  'needs_you',
  'failed',
] as const;
export const PipelineState = z.enum(PIPELINE_STATES);
export type PipelineState = z.infer<typeof PipelineState>;

/**
 * Legal transitions. `submitted` is terminal. Re-queues (an answered unknown
 * question, a retry, dry-run going live) go back to `selected` or `written`.
 * External agents may mark `submitted` from any pre-terminal state they hold a claim on.
 */
export const TRANSITIONS: Record<PipelineState, readonly PipelineState[]> = {
  found: ['filtered', 'skipped'],
  filtered: ['scored', 'skipped'],
  scored: ['selected', 'skipped'],
  selected: ['writing', 'skipped', 'submitted', 'failed'],
  writing: ['written', 'skipped', 'failed', 'selected'],
  written: ['filling', 'skipped', 'submitted', 'selected'],
  filling: ['verified', 'needs_you', 'skipped', 'failed', 'written', 'submitted'],
  verified: ['submitted', 'rehearsed', 'needs_you', 'failed', 'written'],
  rehearsed: ['written', 'selected', 'skipped', 'submitted'],
  needs_you: ['selected', 'written', 'submitted', 'skipped'],
  failed: ['selected', 'written', 'skipped'],
  skipped: ['selected', 'found'],
  submitted: [],
};

export const PipelineRowSchema = z.object({
  jobId: z.string(),
  campaignId: z.string().nullable(),
  state: PipelineState,
  attempts: z.number().int(),
  nextActionAt: z.string().nullable(),
  lastError: z.string().nullable(),
  updatedAt: z.string(),
  /** Null for jobs picked before lanes existed, and for jobs not picked yet: both behave as 'auto'. */
  lane: Lane.nullable().optional(),
  laneAt: z.string().nullable().optional(),
});
export type PipelineRow = z.infer<typeof PipelineRowSchema>;

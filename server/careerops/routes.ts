import type { FastifyInstance } from 'fastify';
import { z } from 'zod/v4';
import { body } from '../routes/util.ts';
import {
  careerOpsSettings,
  CareerOpsSettingsSchema,
  checkCareerOps,
  deepReview,
  exportForReview,
  importCompanies,
  importReviews,
  reportText,
  reviewPlan,
  runStatus,
  saveCareerOpsSettings,
  startReviews,
} from './index.ts';
import { applyView, openInCareerOps, saveNeededAnswers, startDraft } from './apply.ts';

/**
 *   GET  /api/careerops                 settings, check, review plan, last run
 *   PUT  /api/careerops                 settings
 *   POST /api/careerops/companies       import portals.yml companies
 *   POST /api/careerops/reviews         { jobIds? } start reviews (the owner's button)
 *   POST /api/careerops/import          read new reports now
 *   GET  /api/careerops/reviews/:jobId  one job's deep review
 *   GET  /api/careerops/reviews/:jobId/report   the full report, as text
 *   GET  /api/careerops/apply/:jobId    "Fill it with career-ops": the gate, the drafted answers, the questions left
 *   POST /api/careerops/apply/:jobId/draft     step 1, draft the answers (the owner's button)
 *   POST /api/careerops/apply/:jobId/answers   { answers: [{ question, answer }] } the person's answers, to the answer bank
 *   POST /api/careerops/apply/:jobId/open      step 2, open a terminal running career-ops (it stops before Submit)
 */
export async function careerOpsRoutes(app: FastifyInstance) {
  const state = () => {
    const s = careerOpsSettings();
    return { settings: s, check: s.folder ? checkCareerOps(s) : null, plan: reviewPlan(), run: runStatus() };
  };
  app.get('/api/careerops', async () => state());
  app.put('/api/careerops', async (req) => {
    saveCareerOpsSettings(body(CareerOpsSettingsSchema.partial(), req.body));
    return state();
  });
  app.post('/api/careerops/companies', async () => importCompanies());
  app.post('/api/careerops/reviews', { config: { rateLimit: { max: 4, timeWindow: '1 minute' } } }, async (req) => {
    const b = body(z.object({ jobIds: z.array(z.string().max(80)).max(20).optional() }), req.body ?? {});
    return startReviews(b.jobIds ?? []);
  });
  app.post('/api/careerops/import', async () => importReviews());
  app.post('/api/careerops/export', async () => exportForReview());
  app.get('/api/careerops/reviews/:jobId', async (req) => ({ review: deepReview((req.params as { jobId: string }).jobId) }));
  app.get('/api/careerops/reviews/:jobId/report', async (req, reply) => {
    const text = reportText((req.params as { jobId: string }).jobId);
    reply.header('content-type', 'text/plain; charset=utf-8').header('cache-control', 'no-store');
    return reply.send(text);
  });
  const jobId = (req: { params: unknown }) => z.string().min(1).max(80).parse((req.params as { jobId: string }).jobId);
  app.get('/api/careerops/apply/:jobId', async (req) => applyView(jobId(req)));
  app.post('/api/careerops/apply/:jobId/draft', { config: { rateLimit: { max: 4, timeWindow: '1 minute' } } }, async (req) => startDraft(jobId(req)));
  app.post('/api/careerops/apply/:jobId/answers', async (req) => {
    const b = body(z.object({ answers: z.array(z.object({ question: z.string().max(1000), answer: z.string().max(4000) })).max(100) }), req.body ?? {});
    return saveNeededAnswers(jobId(req), b.answers);
  });
  app.post('/api/careerops/apply/:jobId/open', { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (req) => openInCareerOps(jobId(req)));
}

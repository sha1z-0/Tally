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

/**
 *   GET  /api/careerops                 settings, check, review plan, last run
 *   PUT  /api/careerops                 settings
 *   POST /api/careerops/companies       import portals.yml companies
 *   POST /api/careerops/reviews         { jobIds? } start reviews (the owner's button)
 *   POST /api/careerops/import          read new reports now
 *   GET  /api/careerops/reviews/:jobId  one job's deep review
 *   GET  /api/careerops/reviews/:jobId/report   the full report, as text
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
}

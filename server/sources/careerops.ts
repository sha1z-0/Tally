import path from 'node:path';
import { careerOpsSettings } from '../careerops/index.ts';
import { dataRoot, readInbox } from '../careerops/files.ts';
import type { Connector, RawJob } from './types.ts';

/**
 * Works with career-ops (Part C1): the links career-ops's scanner put in the owner's inbox (data/pipeline.md) become one
 * more source for the normal scout, where they are de-duplicated against everything else and scored here like any job.
 * The file is only read, never changed.
 *
 * A link with a company and a title becomes a job. Every link is also offered to the company registry, so a link on a
 * known careers system (Greenhouse, Lever, Ashby…) adds that company's board, and the full posting arrives through it.
 */
export const careerops: Connector = {
  id: 'careerops',
  label: 'career-ops inbox',
  kind: 'feed',
  homepage: 'https://github.com/career-ops-hq/career-ops',
  description: "Links waiting in your career-ops inbox (works with career-ops). Read only; switch the integration on under Settings, Integrations.",
  defaultEnabled: true,
  timeoutMs: 30_000,
  availability: async () => {
    const s = careerOpsSettings();
    return s.enabled && s.folder ? null : 'The career-ops integration is off (Settings, Integrations).';
  },
  run: async (ctx) => {
    const s = careerOpsSettings();
    if (!s.enabled || !s.folder) return [];
    const file = path.join(dataRoot(s.folder, s.dataFolder), 'data', 'pipeline.md');
    const items = readInbox(file);
    ctx.discover?.(items.map((i) => i.url), 'career-ops');
    const jobs: RawJob[] = [];
    let bare = 0;
    for (const i of items) {
      if (!i.company || !i.title) {
        bare++;
        continue;
      }
      const notes = [i.location && `Location: ${i.location}`, i.compensation && `Pay: ${i.compensation}`, i.extra.note && `Note: ${i.extra.note}`].filter(Boolean).join('\n');
      jobs.push({
        source: 'careerops',
        externalId: i.url,
        title: i.title,
        company: i.company,
        location: i.location ?? '',
        remote: /remote/i.test(i.location ?? ''),
        url: i.url,
        descriptionText: notes,
        postedAt: /^\d{4}-\d{2}-\d{2}/.test(i.extra.posted ?? '') ? i.extra.posted : null,
      });
    }
    ctx.log(`career-ops inbox: ${items.length} pending link${items.length === 1 ? '' : 's'}, ${jobs.length} with a company and title${bare ? `, ${bare} bare (offered to the company registry only)` : ''}`);
    return jobs;
  },
};

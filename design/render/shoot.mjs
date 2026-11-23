// Screenshots of the running sample app (made-up data only) for the README and the portfolio renders.
// Start the sample first: node scripts/dev-sample.mjs --demo   (ports 4417 and 5417; it refuses real data folders)
// Then: node design/render/shoot.mjs   → design/shots/tally/*.png
import { chromium } from 'playwright-core';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(here, '../shots/tally');
const base = process.env.SAMPLE_URL ?? 'http://127.0.0.1:5417';

/** [file name, route, width, height, theme, optional scroll target text] */
const SHOTS = [
  ['today-1440-light', '#/today', 1440, 900, 'light'],
  ['today-1440-dark', '#/today', 1440, 900, 'dark'],
  ['today-390-light', '#/today', 390, 844, 'light'],
  ['applications-1440-dark', '#/applications', 1440, 900, 'dark'],
  ['applications-letter-1440-light', '#/applications?job=demo-123&tab=letter', 1440, 900, 'light'],
  ['by-hand-apply-1440-light', '#/applications?f=hand&job=demo-218&tab=apply', 1440, 900, 'light'],
  ['by-hand-apply-1440-dark', '#/applications?f=hand&job=demo-218&tab=apply', 1440, 900, 'dark'],
  ['deep-review-1440-light', '#/applications?f=hand&job=demo-217&tab=deep', 1440, 900, 'light'],
  ['by-hand-390-light', '#/applications?f=hand&job=demo-218&tab=apply', 390, 844, 'light'],
  ['campaigns-1440-light', '#/campaigns', 1440, 900, 'light'],
  ['results-1440-light', '#/campaigns?tab=reports', 1440, 900, 'light'],
  ['inbox-1440-light', '#/inbox', 1440, 900, 'light'],
  ['writing-rules-1440-light', '#/profile?tab=voice', 1440, 900, 'light', 'Writing rules'],
];

const only = process.argv.slice(2);
const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch({ channel: 'msedge' }));
for (const [name, route, width, height, theme, scrollTo] of SHOTS) {
  if (only.length && !only.includes(name)) continue;
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: width < 600 ? 2 : 1, colorScheme: theme });
  await page.goto(base);
  await page.evaluate((t) => localStorage.setItem('bureau.theme', t), theme);
  // The Campaigns routes need the demo campaign's id.
  let target = route;
  if (route.startsWith('#/campaigns')) {
    const id = await page.evaluate(async () => (await (await fetch('/api/campaigns')).json()).campaigns[0]?.id);
    target = route.includes('?') ? route.replace('?', `?id=${id}&`) : `${route}?id=${id}`;
  }
  await page.goto(`${base}/${target}`);
  await page.reload();
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  if (scrollTo) await page.getByRole('heading', { name: scrollTo }).first().evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(outDir, `${name}.png`) });
  console.log(name, await page.locator('h1').first().textContent().catch(() => ''));
  await page.close();
}
await browser.close();

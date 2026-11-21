// Renders every mock in this folder to PNG, in light and dark.
// Usage: node design/renders/round1/shoot.mjs [name-filter]
import { chromium } from 'playwright-core';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const only = process.argv[2];
const files = fs.readdirSync(here).filter((f) => f.endsWith('.html') && (!only || f.includes(only)));
const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch({ channel: 'msedge' }));
for (const f of files) {
  const phone = f.includes('phone');
  const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, deviceScaleFactor: phone ? 2 : 1.5 });
  await page.goto(pathToFileURL(path.join(here, f)).href, { waitUntil: 'domcontentloaded' });
  // Wait for the stylesheet to arrive, then for every face the page uses.
  await page.waitForFunction(() => [...document.styleSheets].length > 1 || document.fonts.size > 0, null, { timeout: 60000 }).catch(() => {});
  const loaded = await Promise.race([
    page.evaluate(async () => { await Promise.all([...document.fonts].map((f) => f.load().catch(() => null))); await document.fonts.ready; return [...new Set([...document.fonts].filter((x) => x.status === 'loaded').map((x) => x.family))].join(', '); }),
    page.waitForTimeout(60000).then(() => 'timeout'),
  ]);
  console.log(f, 'fonts:', loaded || 'none');
  await page.waitForTimeout(500);
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    await page.waitForTimeout(120);
    const out = path.join(here, `${f.replace('.html', '')}-${theme}.png`);
    await page.screenshot({ path: out, fullPage: true });
    const h = await page.evaluate(() => document.documentElement.scrollHeight);
    console.log('wrote', path.basename(out), 'page height', h);
  }
  await page.close();
}
await browser.close();

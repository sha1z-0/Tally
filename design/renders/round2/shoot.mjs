// Renders every mock in this folder to PNG, in light and dark.
// Files with "phone" in the name use a 390 x 844 viewport.
// Usage: node design/renders/round2/shoot.mjs [name-filter]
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
  await page.goto(pathToFileURL(path.join(here, f)).href, { waitUntil: 'networkidle', timeout: 90000 }).catch(() => {});
  // Ask for every weight the mocks use, then check the faces really arrived.
  const fonts = await page.evaluate(async () => {
    const want = ['400 15px Geist', '500 15px Geist', '600 15px Geist', '700 15px Geist', '400 15px "Geist Mono"', '500 15px "Geist Mono"'];
    await Promise.all(want.map((w) => document.fonts.load(w).catch(() => null)));
    await document.fonts.ready;
    return want.filter((w) => !document.fonts.check(w));
  });
  console.log(f, fonts.length ? `MISSING FONTS: ${fonts.join(', ')}` : 'fonts ok');
  await page.waitForTimeout(300);
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
    await page.waitForTimeout(120);
    const out = path.join(here, `${f.replace('.html', '')}-${theme}.png`);
    if (phone) {
      // A full-page shot pins fixed bars to the first screen; grow the viewport instead so they sit at the bottom.
      const full = await page.evaluate(() => document.documentElement.scrollHeight);
      await page.setViewportSize({ width: 390, height: Math.max(844, full) });
      await page.waitForTimeout(120);
      await page.screenshot({ path: out });
      await page.setViewportSize({ width: 390, height: 844 });
    } else {
      await page.screenshot({ path: out, fullPage: true });
    }
    const [h, w] = await page.evaluate(() => [document.documentElement.scrollHeight, document.documentElement.scrollWidth]);
    console.log('wrote', path.basename(out), 'height', h, w > (phone ? 390 : 1440) ? `OVERFLOW width ${w}` : '');
  }
  await page.close();
}
await browser.close();

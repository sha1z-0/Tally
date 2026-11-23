// Renders the README picture and the portfolio boards with the Chrome or Edge you already have.
//   hero.html          → design/shots/hero.png
//   board-*.html       → design/shots/portfolio/*.png
// Usage: node design/render/render.mjs [name …]   (names without .html; none = all)
// The boards use screenshots in design/shots/tally/; refresh those first with design/render/shoot.mjs.
import { chromium } from 'playwright-core';
import { fileURLToPath, pathToFileURL } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const shots = path.resolve(here, '../shots');
fs.mkdirSync(path.join(shots, 'portfolio'), { recursive: true });

const pages = fs
  .readdirSync(here)
  .filter((f) => f === 'hero.html' || /^board-.+\.html$/.test(f))
  .map((f) => f.replace(/\.html$/, ''));
const only = process.argv.slice(2);

const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch({ channel: 'msedge' }));
for (const name of pages) {
  if (only.length && !only.includes(name)) continue;
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1.5 });
  await page.goto(pathToFileURL(path.join(here, `${name}.html`)).href);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  const out = name === 'hero' ? path.join(shots, 'hero.png') : path.join(shots, 'portfolio', `${name.replace(/^board-/, '')}.png`);
  await page.screenshot({ path: out });
  console.log('wrote', path.relative(path.resolve(here, '../..'), out));
  await page.close();
}
await browser.close();

// Renders the mocks in this folder to PNG with the Chrome or Edge already installed.
// Usage: node design/renders/leads/render.mjs [name-filter]
import { chromium } from 'playwright-core';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const only = process.argv[2];
// [html, png, theme, phone, query]
const shots = [
  ['leads-list', 'leads-list-light', 'light'],
  ['leads-list', 'leads-list-dark', 'dark'],
  ['lead-panel', 'lead-email-light', 'light', false, 'tab=email'],
  ['lead-panel', 'lead-why-light', 'light', false, 'tab=why'],
  ['today-leads', 'today-leads-light', 'light'],
  ['campaign-leads', 'campaign-leads-light', 'light', false, 'mode=read'],
  ['campaign-leads', 'campaign-leads-edit-light', 'light', false, 'mode=edit'],
  ['lead-phone', 'lead-phone-light', 'light', true],
  ['careerops-apply', 'careerops-apply-start-light', 'light', false, 'mode=start'],
  ['careerops-apply', 'careerops-apply-drafted-light', 'light', false, 'mode=drafted'],
];
const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch({ channel: 'msedge' }));
for (const [html, png, theme, phone, query] of shots) {
  if (only && !png.includes(only)) continue;
  const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await page.goto(`${pathToFileURL(path.join(here, `${html}.html`)).href}?theme=${theme}${query ? `&${query}` : ''}`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(here, `${png}.png`), fullPage: true });
  console.log('wrote', `${png}.png`, 'height', await page.evaluate(() => document.documentElement.scrollHeight));
  await page.close();
}
await browser.close();

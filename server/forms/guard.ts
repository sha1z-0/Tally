import { envVar } from '../env.ts';
import type { BrowserContext, Page } from 'playwright-core';

/**
 * The submit guard: while Tally fills a form, the page cannot submit it.
 * A capture-phase `submit` listener cancels every submit event, and
 * `form.submit()` / `form.requestSubmit()` do nothing, unless Tally opened the
 * gate for the one click it means (a wizard's Next, or the final, verified
 * submit). This catches implicit submission (Enter in a text field), widgets
 * that submit on their own, and anything else that would send an unverified
 * application. It changes nothing a site can detect about the browser.
 */
const GUARD = String.raw`(() => {
  if (window.__tallyGuard) return;
  window.__tallyGuard = true;
  window.__tallyAllowSubmit = false;
  window.__tallyBlockedSubmits = 0;
  const blocked = () => { window.__tallyBlockedSubmits = (window.__tallyBlockedSubmits || 0) + 1; };
  // The application form: one holding the fields Tally fills (helper forms, e.g. a direct-to-storage upload, pass).
  const isApp = (f) => !!f && !!f.querySelectorAll && f.querySelectorAll('input:not([type=hidden]):not([type=file]), select, textarea').length >= 2;
  document.addEventListener('submit', (e) => {
    if (!window.__tallyAllowSubmit && isApp(e.target)) { e.preventDefault(); e.stopImmediatePropagation(); blocked(); }
  }, true);
  const P = HTMLFormElement.prototype;
  const submit = P.submit;
  P.submit = function () { if (!window.__tallyAllowSubmit && isApp(this)) { blocked(); return; } return submit.call(this); };
  if (P.requestSubmit) {
    const rs = P.requestSubmit;
    P.requestSubmit = function (s) { if (!window.__tallyAllowSubmit && isApp(this)) { blocked(); return; } return rs.call(this, s); };
  }
})()`;

/** Arm the guard in every current and future document of this context. */
export async function armSubmitGuard(ctx: BrowserContext, page: Page) {
  if (envVar('FORMS_DEBUG_NO_GUARD') === '1') return;
  await ctx.addInitScript(GUARD).catch(() => {});
  for (const f of page.frames()) await f.evaluate(GUARD).catch(() => {});
}

/** Open (or close) the gate in every frame. */
export async function allowSubmit(page: Page, on: boolean) {
  for (const f of page.frames()) {
    if (f.isDetached()) continue;
    await f.evaluate(`(() => { if (!window.__tallyGuard) ${GUARD}; window.__tallyAllowSubmit = ${on ? 'true' : 'false'}; })()`).catch(() => {});
  }
}

/** How many submits the guard stopped (for the run log). */
export async function blockedSubmits(page: Page): Promise<number> {
  let n = 0;
  for (const f of page.frames()) n += Number(await f.evaluate('window.__tallyBlockedSubmits || 0').catch(() => 0)) || 0;
  return n;
}

/** Run `fn` with the gate open, then close it again. */
export async function withSubmitAllowed<T>(page: Page, fn: () => Promise<T>): Promise<T> {
  await allowSubmit(page, true);
  try {
    return await fn();
  } finally {
    await page.waitForTimeout(150).catch(() => {});
    await allowSubmit(page, false);
  }
}

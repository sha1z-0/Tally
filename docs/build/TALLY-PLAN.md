# Tally: front-end redesign, lanes by grade, and career-ops

A build plan for the implementer (Claude Opus 5.5). Written 21 November 2026. Read it top to bottom once before starting; you have no memory of the conversation that produced it.

## 0. Start here

1. Read [`PRODUCT.md`](../../PRODUCT.md), then this plan to the end.
2. Check the baseline before changing anything: `npm run typecheck` and `npm run selfcheck` both pass on the commit this plan shipped in. If they do not, stop and tell the owner; do not build on a red baseline.
3. Make your own working copy. From the main folder:

   ```bash
   git worktree add ../JobHunt-tally -b redesign-tally v2
   ```

   Work only in `../JobHunt-tally`. The main folder may be running the owner's live app.
4. Run the app on sample data, never on the owner's `data/` folder. `scripts/ui-smoke.ts` shows the environment that does this: `TALLY_DATA_DIR` set to a scratch folder, `TALLY_REPLAY=1` (recorded Claude answers, no API calls), `TALLY_JOBSPY_PYTHON=none`, `TALLY_EMBED=hash`, a random `TALLY_MASTER_KEY`, and a different `TALLY_PORT` from the owner's 4317. For interface work use `npm run dev:server` and `npm run dev:web` with those variables set.
5. The made-up candidate and companies for screens are in `fixtures/profile/` and in the mock HTML files. Use them for every picture.
6. Begin with Phase 0 in section 6: the remaining pictures. Then stop and show the owner.

**Three things the owner still has to decide. Ask; do not assume.**

- **The name.** "Tally" is a working name shared with two well-known products (section 9). Keep it in one constant.
- **New font packages.** Adding Geist means an `npm install`. Ask before running it.
- **Publishing.** Nothing is pushed to GitHub without the owner saying so. The public history uses the owner's GitHub no-reply address; this repository's local git config is already set to it. Do not change it, and never put the owner's name, email, phone, city or real usage numbers into any file.

## 1. What you are building

The app in this repository is a local-first job-hunting agent (Node 24, Fastify, node:sqlite, React 19 + Vite). Its working name was "Bureau". The owner has approved a new look, working name **Tally**, and a simpler navigation. This plan has two parts:

- **Part A (required):** rebuild the web interface in the Tally design, with 15 sidebar items merged into 6.
- **Part B (after A):** three lanes by grade. The best-matched jobs are prepared with the best writing and finished by the owner by hand; the next tier is applied by the bot as today. Includes per-lane models, an editable writing rulebook, a 48-hour clock, alerts and a results view.
- **Part C (optional, after B):** [career-ops](https://github.com/career-ops-hq/career-ops) as a second source of jobs and as a reviewer for by-hand jobs.

Do the parts in order. Stop after each part and show the owner before starting the next.

Product facts are in [`PRODUCT.md`](../../PRODUCT.md). Read it first.

### The approved pictures (source of truth for the look)

| File | Shows |
|---|---|
| `design/renders/round1/c-tally-light.png`, `c-tally-dark.png` | Today screen, approved |
| `design/renders/round1/c-tally.html` | Its working HTML and CSS: copy token values and component CSS from here |
| `design/renders/round1/c-tally-applications-light.png`, `-dark.png` | Applications screen with the Lane and Deep review columns from Parts B and C (illustration, not yet approved) |
| `design/renders/round1/c-tally-applications.html` | Its HTML (built by `build-applications.py`) |
| `design/renders/round1/shoot.mjs` | Renders any `*.html` in that folder to PNG in light and dark |

Only the Today screen is approved. See the gate in Phase 0.

## 2. Rules that hold throughout

1. **Never fabricate.** Renders and seed data use made-up people and companies (see `fixtures/`). Never the owner's real data, never invented testimonials or user counts.
2. **In Part A, do not touch the back end's behaviour** except the small read-only additions this plan names: no changes to matching, writing, form filling or sending. Parts B and C do change the back end, only as their sections describe, and every change there needs selfchecks.
3. **Work in a separate git worktree and branch** (`redesign-tally`, from `v2`; see section 0). The owner's running app serves `dist/web` from the main folder; building there replaces the live interface with unreviewed work. Use `TALLY_DATA_DIR` pointed at a scratch folder and the fixtures for your dev server, never the owner's `data/`.
4. **Start from a clean tree.** Everything up to this plan is committed on `v2`. If `git status` shows changes you did not make, stop and ask the owner; they may be editing.
5. **Do not run or start campaigns, and do not kill the owner's running server.** Earlier sessions were refused both by the permission system. Use your own dev server on its own port.
6. **Disk is tight** (about 4 GB free). No Docker image builds. One `node_modules`.
7. **No CAPTCHA solving, no logged-in LinkedIn or Indeed automation, secrets only in the vault and never printed.** These are product rules; the interface must never offer them.
8. **The name is Tally (formerly Bureau).** Keep the product name in one constant (`web/src/brand.ts`: `APP_NAME = 'Tally'`) and use it everywhere. When this plan was written the npm package, repository, launcher, environment variables and database file still carried the old name; they have since been renamed too (`Tally.cmd`, `TALLY_*`, `data/tally.db`), with the old names still read so existing installs keep working. See section 9.
9. Commit in small steps. End commit messages with the attribution line the session's instructions give you.

## 3. The design system

Take exact values from `c-tally.html`. Summary:

### Colour

| Token | Light | Dark | Use |
|---|---|---|---|
| `--ground` | `#ffffff` | `#0b0b0b` | Page |
| `--ink` | `#0b0b0b` | `#f4f4f4` | Text, primary buttons, strong rules |
| `--ink-2` | `#454545` | `#bdbdbd` | Secondary text |
| `--ink-3` | `#6a6a6a` | `#909090` | Tertiary text, labels |
| `--line` | `#e4e4e4` | `#262626` | Hairlines |
| `--line-strong` | `#0b0b0b` | `#f4f4f4` | Section rule, selected markers, button borders |
| `--fill` | `#f4f4f4` | `#161616` | Selected row, active nav |
| `--faint` | `#c9c9c9` | `#3d3d3d` | Unreached step marks, "found only" lines |
| `--signal` | `#d83a00` | `#ff7a45` | Text that means "needs you" |
| `--signal-fill` | `#ff4d00` | `#ff5a14` | Fills that mean "needs you" |
| `--signal-soft` | `#ffe9df` | `#2e1509` | Rare tinted background |

**The one colour rule:** orange means "this needs the owner" and nothing else. Not errors in general, not branding, not hover. Success and neutral states are black, white and grey. If a true failure state needs colour, add one red token and use it only for failures.

Dark mode is the same layout with the tokens swapped. Check every screen in both.

### Type

- **Geist** for everything; **Geist Mono** only for figures that are data (counts, money, times, scores). Never for labels or prose.
- Self-host both. The project already bundles fonts through `@fontsource` packages; add `@fontsource-variable/geist` and `@fontsource-variable/geist-mono` (ask the owner before running `npm install`, since it downloads packages) and remove the old font packages and `web/src/assets/fonts` once nothing uses them.
- Scale: page title 28/700 at −0.03em; question or panel heading 19–21/600 at −0.02em; section heading 14/600; body 15/400; small 13.5; label 12.5. Line height 1.5 body, 1.1–1.3 headings.
- Big mono figures with punctuation look gappy ("4 . 6"). Set large figures in Geist with `font-variant-numeric: tabular-nums`; keep mono for small table figures.

### Shape and space

- Radius 4px on controls, 3px on tags. Nothing rounder.
- **No cards.** Sections are separated by hairlines and space. One bordered box is allowed per screen where content must be lifted out (the note box in the Applications panel is the example). No shadows.
- Columns are divided by 1px vertical hairlines with 28px padding each side.
- Buttons: 36px tall (30px small). Primary is solid ink. Default is ink border on ground. Quiet is a grey border and grey text. One primary per view.
- "Stop everything" always sits alone, at the bottom of the rail, away from other buttons.

### Components to build (in `web/src/tally/`)

| Component | Notes |
|---|---|
| `Shell` | 208px text-only left rail, hairline on the right. Active item: `--fill` background and a 2px ink bar on the left. Counts in mono; the Today count is an orange block when above zero. Foot: running state, next scout time, Stop everything. |
| `PhoneNav` | Under 720px the rail becomes a bottom bar with the five main tabs (Today, Applications, Campaigns, Inbox, Profile); Settings moves into Profile's header. |
| `CountStrip` | The signature element. One vertical line per job found today, in time order. Height and width by how far it got: found 22px/1.2px grey, scored 46px, picked 62px, written 76px, sent 96px/3.4px ink, held for you 96px/3.4px orange. Hour ticks underneath. Above it, the five totals. Must have a text alternative (the totals) and a tooltip or tap target per tall line that names the job. |
| `Steps` | Five 4×16px marks: Found, Scored, Written, Sent, Reply. Ink when done, orange when held, faint when not reached. Always paired with the state in words. |
| `NeedsYou` | The queue of things only the owner can do. First item open in full, the rest as rows. Four kinds: form question, CAPTCHA, draft to approve, reply. |
| `Tag` | Outlined 12px label. Orange outline only for needs-you kinds. |
| `Seg` | Segmented control (Yes/No, lane filter). |
| `Rows`, `Figures` | Label/value lists with hairlines, used for spend, facts and review summaries. |
| `Panel` | Right-hand detail panel (470px on desktop, full screen on phone) with tabs. |
| `Btn`, `Field`, `Switch`, `Tabs`, `Empty`, `Toast`, `Modal` | Restyle the existing ones in `web/src/ui.tsx` and `kit.tsx`; keep their props so pages change less. |

Logo: four vertical strokes with one diagonal orange stroke (see the SVG in `c-tally.html`). Regenerate `web/public/favicon.svg` and the PNG icons in `web/public/icons` from it.

### Things this design refuses

Cards as page structure, shadows, gradients, rounded pills, coloured side stripes, small uppercase tracked labels above headings, emoji as icons, a second accent colour, sparklines or rings standing in for content.

## 4. Navigation: 15 items become 6

| New tab | Route | Absorbs these current pages |
|---|---|---|
| **Today** | `#/today` | Overview; Questions; the "Needs you" part of Dispatch; drafts waiting in Studio |
| **Applications** | `#/applications` | Pipeline, Jobs, Studio, Dispatch, form runs (FormRunView), JobTimeline |
| **Campaigns** | `#/campaigns` | Campaigns, Digests, per-campaign sources |
| **Inbox** | `#/inbox` | Inbox, follow-ups, interview crash plans (from Learning) |
| **Profile** | `#/profile` | Profile, answer bank, voice bank, learning list and weekly gaps (from Learning) |
| **Settings** | `#/settings` | Settings, Sources and SourceHealth, Forms recipes, Agents and API |

Old routes must keep working. Add redirects: `overview`→`today`; `questions`→`today`; `pipeline`, `jobs`, `studio`, `dispatch`→`applications` (carry any `?job=` id so it opens that job's panel, and map old filters to the new lane filter); `digests`→`campaigns?tab=reports`; `learning`→`profile?tab=skills`; `sources`→`settings?tab=sources`; `forms`→`settings?tab=forms`; `agents`→`settings?tab=api`. Telegram alerts, digests and emails link to old routes, so test each redirect.

The welcome wizard (`Welcome.tsx`) stays a separate full-screen flow, restyled.

## 5. Screen by screen

Reuse the data hooks in `web/src/api.ts` and the logic inside the current pages. Move logic; do not rewrite it. Each current page file is listed so you know where the behaviour lives.

### Today (approved render)

1. Title "Today", the date, and two buttons: Run a scout now (quiet), Pause.
2. `CountStrip` with totals: found, scored, picked, sent, need you.
3. Three columns:
   - **Needs you:** the queue. Sources: open unknown questions (`Questions.tsx`), pipeline jobs in `needs_you` (`Dispatch.tsx`), drafts awaiting approval (`Studio.tsx`), unhandled interview or question replies (`Inbox.tsx`). Order: replies with an interview first, then questions that unblock the most jobs, then CAPTCHAs, then drafts. Each item's action must do the real thing in place (save the answer, open "Finish in browser", open the draft, open the reply).
   - **In progress:** jobs in `selected`, `writing`, `written`, `filling` plus today's `submitted`, with `Steps` and the state in words.
   - **Spend and Recent:** today, month, budget, cost per application sent; then the last few events in plain words.
4. Empty state: when nothing needs the owner, the first column says so in one line and shows what happens next ("Next scout at 14:40").
5. When nothing is running: one plain banner explaining why (stopped, paused, budget reached, key rejected) with the fix.

New read-only endpoint, if the existing ones cannot supply it cheaply: `GET /api/today` returning the strip (`[{jobId, title, company, foundAt, furthest}]` for jobs found since local midnight), the queue, the in-progress rows and spend. Put it in `server/routes/` with a selfcheck in `scripts/checks/`.

### Applications

One table, hairline rows: Role and company, Progress (`Steps`), Match (the app's score), Deep review (Part C, hidden until it exists), Lane (Part B), Now (state in words, including the skip reason when skipped).

- Filter bar: All, Applies itself and By hand (both Part B), Needs you, Sent, plus a "Skipped" view behind a link with the reason shown for each. Search by role or company. Campaign filter.
- A "Board" toggle keeps the current kanban (`StagesBoard.tsx`) for those who use it; the table is the default.
- Clicking a row opens `Panel` with tabs: **Why** (score, requirement matches, gaps, skip reason; from Jobs and JobTimeline), **Letter and CV** (read, edit, approve, rewrite with notes, fact-check result; from `Studio.tsx` and `Writer.tsx`), **Form** (what was filled, screenshot, Finish in browser, mark applied; from `Dispatch.tsx` and `FormRunView.tsx`), **History** (the timeline).
- The raw list of every posting found (tens of thousands) is not shown by default. Reach it through the Skipped view with its own search.

### Campaigns

List of campaigns with state, today's sent count, budget used. Opening one shows tabs: **Settings** (the existing form from `Campaigns.tsx`), **Reports** (digests, from `Digests.tsx`), **Sources** (which sources this campaign uses). New campaign stays a guided form.

### Inbox

Tabs: **Replies** (classified messages linked to their application), **Follow-ups**, **Interview prep** (crash plans from `Learning.tsx`). If the mailbox is not connected, say so at the top with a link to the setting.

### Profile

Tabs: **CV and facts**, **Answers** (answer bank), **Voice** (voice bank), **Links**, **Skills** (learning list and weekly gaps from `Learning.tsx`). Editors already exist in `web/src/editors.tsx`.

### Settings

Tabs: **Claude and budget**, **Email**, **Sources** (`Sources.tsx`, `SourceHealth.tsx`), **Forms** (recipes and coverage from `Forms.tsx`), **API and agents** (`Agents.tsx`), **System** (start with Windows, keep awake, security, theme).

## 6. Phases

Each phase ends with: `npm run typecheck` clean, both themes checked in the browser at 1440, 1024, 768 and 390 wide, and a commit.

**Phase 0. Remaining pictures, then stop for approval.** Build static mocks in `design/renders/round2/` (copy the approach of `c-tally.html`) for: Applications with the panel open on "Letter and CV", Campaigns (list and one open), Inbox, Profile, Settings, and the phone versions of Today and Applications (name those files with `phone` so `shoot.mjs` uses a phone viewport). Render light and dark. **Show the owner and wait for approval.** The owner's rule is that no production front-end code is written before the pictures are approved. The Applications picture in `round1` is an illustration only.

**Phase 1. Foundation.** New tokens file, fonts, base styles, `brand.ts`, the components in section 3, `Shell`, `PhoneNav`, routes and redirects. Old pages render inside the new shell until they are replaced, so the app works at every commit. Replace `web/src/styles/tokens.css` and split the 4,200-line `app.css` as pages move: new styles live beside their component, and old rules are deleted when their page is.

**Phase 2. Today.** Including `GET /api/today` if needed.

**Phase 3. Applications** (table, filters, board toggle, panel with four tabs).

**Phase 4. Campaigns and Inbox.**

**Phase 5. Profile and Settings**, and the welcome wizard.

**Phase 6. Finish.** Icons and manifest, empty and error states on every screen, keyboard focus rings (2px ink, offset 2px), text selection colours, scrollbars, reduced-motion. Delete unused old CSS, components and font files. Update `scripts/ui-smoke/*.ts` (five step files navigate by the old routes and labels) and `scripts/e2e` where they touch the interface. Re-render the README picture (`design/render/hero.html`) and replace the README screenshots. Write the new `design/DESIGN.md` from what was actually built, replacing the old cream-and-crimson record.

**Done means:** `npm run typecheck`, `npm run selfcheck`, `npm run ui-smoke` and `npm run e2e -- --strict` pass (all four passed, or were skipped for want of a build, on the commit this plan shipped in); every old route redirects; contrast is at least 4.5:1 for body text in both themes; nothing overflows from 320 to 1920 wide.

## 7. Part B: three lanes by grade

Agreed with the owner on 21 November 2026. This part changes back-end behaviour, so rule 2 in section 2 does not apply to it; every change here needs selfchecks.

### Why

In the owner's first weeks of real use, top-graded jobs (grade A or S, a score of 78 or more; cut-offs are in `gradeFor`, `server/match/scoring.ts`) were rare, about one a day, and **most of them were thrown away** because the bot could not reach the site: local job boards behind a bot check, aggregators that only link out, and discussion threads with no email. The best matches are the ones the bot loses. They are also few enough for a person to handle.

### The lanes

| Grade | Score | Lane | What happens |
|---|---|---|---|
| S, A | 78+ | **By hand** | Best writing, form filled but not submitted, the owner presses Submit |
| B | 65–77 | **Applies itself** | As today: the bot writes, fills and submits |
| C and below | under 65 | Skipped | As today, unless the campaign's minimum is set lower |

- The cut-off is a campaign setting, `byHandFrom`, with values `'S' | 'A' | 'B' | 'off'`; default `'A'` for new campaigns. `'off'` gives today's behaviour, and campaigns that existed before Part B get `'off'` until the owner changes it. The campaign's existing `minScore` still decides what the bot applies to.
- The lane is stored per job (add a `lane` column to `pipeline`: `auto` or `hand`), set when the job is picked, and the owner can change it per job with one click ("Let it apply itself" and "I'll do this one").
- **Unreachable A jobs are no longer filtered out.** The `unreachable` hard filter (`server/match/reach.ts`, `filters.ts`) currently drops them before scoring. Change it so an unreachable job is still scored, and if it grades into the by-hand lane it is kept there; if it grades lower it is skipped with the same reason as now. Scoring costs a fraction of a cent on Haiku, and this is the change that rescues them.

### What "by hand" means in practice

1. **Tally writes the application**, not career-ops: tailored CV, letter, subject line and form answers, in quality mode, through the existing writer with its truth lock. One CV per job, one source of truth.
2. **If the form is reachable** (Greenhouse, Lever, Ashby, Workday and the rest): Tally fills it in a visible browser and stops before Submit. This is the existing "Finish in browser" behaviour, used as the default for this lane and not only after a failure. The owner reads it, changes what they like, solves any CAPTCHA and submits.
3. **If the site cannot be opened by the bot** (rozee.pk, LinkedIn-only, a thread with no email): Tally shows a "ready to paste" view: the CV PDF to download, the letter, and each likely form answer with a Copy button, plus the link. The owner applies on the site and presses "I've applied".
4. Either way the job then enters the pipeline as sent, so cooldowns, reply matching and totals stay right.

### Writing by tier

- Add per-lane model settings. By-hand jobs use **Claude Opus 5.5** (`claude-opus-5-5`) in quality mode for `evidence`, `write_cv`, `write_letter`, `critic`, `humanize` and `answer_q`. Auto-lane jobs keep the models and the campaign's writing mode the owner has set (currently Sonnet 5.5). Model choice lives in `server/ai/claude.ts` (`modelFor`, settings key `ai`); extend it to take the lane, and show both columns in Settings.
- A letter that fails a style measure in the by-hand lane is **never discarded**. It is shown to the owner with the failing measures listed, because the owner is about to read it anyway.

### The writing rulebook

Most of this exists: letters are built from the owner's voice bank (`server/profile/voice.ts`), a humaniser pass removes known AI habits (`server/writer/humanize.ts`, `humanizer.ts`), and a style check measures sentence-length spread, banned phrases, dashes, lists of three and reuse of the owner's own passages (`server/writer/lint.ts`). Add:

1. **A visible, editable rulebook** (Profile → Voice → "Writing rules"). It shows the rules the writer and the style check actually use, in plain words, grouped as: words and phrases never used, structures to avoid, how sentences should vary, what an opening and a closing may do. The owner can add a banned phrase, switch a rule off, or loosen a measure. Store it in settings; `lint.ts` and the prompts read from it.
2. **Build the first version of the rulebook from evidence.** Review published research comparing machine-written and human-written text, and writing-style guides aimed at removing AI habits, and turn what they agree on into rules. Cite each source in a new `docs/WRITING-RULES.md`. Do not copy any guide's text; write the rules in your own words. Claude Code skills cannot run inside the app; only their ideas can be written into the rulebook.
3. **Learn from the owner's edits.** When the owner edits a letter before it goes out, save their final version as a new voice-bank passage (marked "from an edit", capped so the bank stays small, and the owner can delete any of them) and add any phrase they removed twice to a "suggested banned phrases" list for them to accept.
4. **Honest limits, stated in the interface:** the aim is a letter that sounds like the owner and is true. No setting promises that a detector will not flag it. A form that asks the applicant to confirm no AI was used is never ticked by the app; in the by-hand lane the owner answers it.

### The 48-hour clock

A by-hand job the owner has not acted on within 48 hours of being picked (campaign setting `byHandHours`, default 48, 0 to disable) falls back: if the form is reachable, it moves to the auto lane and the bot applies; if not, it is skipped with the reason "not done by hand in time". The remaining time is shown on each by-hand job.

### Alerts

When by-hand jobs are ready, send one message through the existing channels (`server/notify`: Telegram, ntfy, email): "3 A-grade jobs are ready, about 10 minutes." At most one alert per few hours; a setting turns it off.

### Measuring it

Record the lane on every sent application. Add a "Results" view (Campaigns → Reports): applications sent, replies and interviews, split by lane, by source and by grade. This is the evidence for moving the cut-off, and the honest numbers the README can publish later. It depends on the mailbox being connected; say so when it is not.

### Interface for Part B

- Applications: the Lane column and the "Applies itself" / "By hand" filters from the mock, a countdown on by-hand rows, and the lane switch in the job panel.
- Today: by-hand jobs that are ready appear in the Needs-you queue as their own kind ("Ready for you"), with "Open the filled form" or "Open the ready-to-paste view".
- Campaign settings: `byHandFrom`, `byHandHours`.
- Settings: models per lane.

### Phases for Part B

- **B1:** `lane` on the pipeline, `byHandFrom` and `byHandHours` in the campaign contract (`server/contracts/campaign.ts`) with defaults that keep old campaigns unchanged, lane assignment at selection (`server/match/select.ts`), the changed handling of unreachable jobs, the worker stopping before Submit for by-hand jobs (`server/campaign/worker.ts`). Selfchecks for each, including "an old campaign behaves exactly as before".
- **B2:** per-lane models; by-hand letters never discarded; the ready-to-paste view.
- **B3:** the 48-hour clock and alerts.
- **B4:** the rulebook, `docs/WRITING-RULES.md`, learning from edits.
- **B5:** the Results view.

## 7a. Part C: career-ops as a second source and a reviewer

Optional, after Part B. The by-hand lane works without it; career-ops makes it richer.

### What career-ops is

[career-ops](https://github.com/career-ops-hq/career-ops) (MIT, about 83,000 stars) is a folder the user installs with `npx @santifer/career-ops init` and drives from an AI command-line tool (Claude Code by default). It never submits an application. Facts checked against its documentation on 21 November 2026:

- **Its scanner** reads a company list (`portals.yml`, about 180 companies) and many job-board feeds, and appends new links to an inbox file, `data/pipeline.md`: a `## Pending` heading followed by `- [ ] https://…` lines. A second "lane" inbox can be named with the `CAREER_OPS_PIPELINE` environment variable.
- **Its evaluation** writes a report per job at `reports/{###}-{company-slug}-{YYYY-MM-DD}.md` whose header has `**Score:** X.X/5`, `**Legitimacy:**`, `**URL:**`, `**Archetype:**`. Evaluation-only mode (`oferta`) writes no CV. A batch runner (`batch/batch-runner.sh`, input `batch/batch-input.tsv`: id, url, source, notes) evaluates many jobs with headless `claude -p` workers.
- **Other modes** find a person to contact and draft a note of 300 characters or less (`contacto`), and run interview practice.
- Its own profile lives in `cv.md` and `config/profile.yml`.

Formats can change between releases. Read the installed version's `docs/ARCHITECTURE.md` and `modes/pipeline.md` before coding, parse tolerantly, and record the version you tested against.

### One scoring step, two sources

Do not run two pipelines side by side; the same job would be found twice and scored twice.

1. **Tally stays the only place jobs are scored.**
2. **career-ops's finds become one more source.** A new source connector (`server/sources/careerops.ts`) reads the `- [ ]` links from the user's career-ops inbox file and feeds them into the normal scout, where they are de-duplicated against everything else by URL and fingerprint.
3. **Its company list becomes Tally's too.** Offer a one-click import of `portals.yml` companies into Tally's company registry (`server/scout/`), skipping ones already there. After that, Tally's own scanner covers them and the career-ops scanner is optional.

### The reviewer

For by-hand jobs only (and any job the owner asks about):

1. **Settings → Integrations → career-ops:** a folder path, a "Check" button (finds `package.json`, reports the version, checks the `claude` command exists), and a daily limit on reviews. Off by default.
2. **Export:** `server/careerops/` writes a lane inbox file inside the career-ops folder (suggest `data/pipeline.tally.md`) and never edits the user's own `data/pipeline.md`. It may write `cv.md` and `config/profile.yml` from Tally's profile **only if they do not exist**, with the owner's confirmation.
3. **Run:** start evaluation-only reviews by spawning the user's own command-line tool with `CAREER_OPS_PIPELINE` set, or the batch runner. Never bundle or copy career-ops code. **Tally writes the CV and letter; do not ask career-ops to generate its own.** Each review spends tokens on the owner's own account: show an estimate first, respect the daily limit.
4. **Import:** watch `reports/`; match a report to a job by normalised URL; store score, legitimacy, a short summary, the contact note if there is one, and the report path in a new table `career_ops_reviews` (job_id, score, legitimacy, summary, contact_note, report_path, version, reviewed_at).
5. **Interface** (see `c-tally-applications-light.png`): a **Deep review** column in Applications and a **Deep review** tab in the job panel: the score, CV match, posting check, pay estimate labelled as an estimate, the contact note with a Copy button, and "Open full report". The "Fill the form with me" button in the mock becomes Tally's own "Open the filled form" from Part B.
6. **Interview practice:** when a reply is classified as an interview, offer "Practise with career-ops" beside Tally's own crash plan.

### Rules for Part C

- **Wording:** "works with career-ops" and "by career-ops" where its output is shown. Do not present its work as this app's, and do not use its name or logo in this product's name. Its trademark policy welcomes "works with" wording and reserves the name for its own products.
- Never copy its score into Tally's own match score. Show both.
- Everything stays on the machine. Nothing is uploaded by this app.
- No hard dependency: with the integration off, hide the column, the tab and the settings.

### Phases for Part C

- **C1:** settings and check; the inbox source connector; the company-list import. Selfchecks with a fake career-ops folder in `fixtures/`.
- **C2:** export, run and import of reviews; the `career_ops_reviews` table; a tolerant report parser with sample reports as fixtures (write the samples yourself with made-up companies; do not copy real reports).
- **C3:** the Deep review column and tab; the contact note; interview practice link.

### Later, if wanted

- Port the contact finder into Tally itself so every by-hand job gets a note without career-ops installed. This is probably the single most valuable piece.
- A career-ops plug-in that pulls jobs from Tally's API, for people who work mainly in career-ops.

## 8. Known risks

| Risk | What to do |
|---|---|
| Old CSS (4,200 lines) fights the new styles | Scope new styles under a `tally` class on the shell until the last old page is gone |
| The Today queue hides something a current page showed | Before deleting a page, list every action it offered and tick each one off against the new screens |
| Links in old Telegram messages and digests break | The redirect table in section 4, with a test per route |
| Monochrome makes failures invisible | Every state is also written in words; add one red token for true failures only |
| The count strip is unreadable to screen readers | Totals in text above it; each tall line focusable with its job named |
| career-ops changes a file format | Tolerant parser, version recorded, integration degrades to "report available, open it" |
| The by-hand lane fills up and good jobs go stale | The 48-hour clock, the daily alert, and the one-click "Let it apply itself" |
| Old campaigns change behaviour when lanes ship | `byHandFrom` defaults to `off` for campaigns created before Part B and to `A` for new ones; a selfcheck proves an old campaign is untouched |
| Opus on every by-hand job raises cost | By-hand jobs are about one a day; show the per-lane spend in Settings and keep the campaign budget as the hard stop |

## 9. The name

"Tally" is the working name for the look. Two existing products share it: Tally (TallyPrime), accounting software that is very widely used in South Asia, and Tally, an online form builder. A public repository with the same name will be hard to find in search and may confuse people. Raise this with the owner before anything public is renamed. Because the name lives in one constant, changing it later is a one-line edit plus new icons.

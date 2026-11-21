# Tally: design record

**Surface mode:** Operate. The owner opens it to see what happened, do the few things only they can do, and leave. Precision over decoration.

**Brief (approved by the owner):** monochrome, with one colour that means "this needs you". No cards, no shadows, no gradients. The approved pictures are `design/renders/round1/c-tally.html` (Today) and `design/renders/round2/*.html` (the other screens and the phone).

The product name lives in one constant, `web/src/brand.ts` (`APP_NAME`). The page title, the install manifest and the offline reply carry the same name, and `scripts/checks/t6-finish.ts` keeps them in step.

`design/design-book.html` and `design/shots/overhaul/` record the previous design (cream, crimson and leather) and are kept for history only.

## Where things live

| What | File |
|---|---|
| Colour, type and spacing tokens | `web/src/styles/tokens.css` |
| Shell, components, focus, phone bars | `web/src/tally/tally.css` |
| One stylesheet per screen | `web/src/tally/{today,applications,campaigns,inbox,profile,settings}.css` |
| Components | `web/src/tally/components.tsx` (Logo, Steps, Tag, Seg, Rows, Figures, LinkTabs, Panel, CountStrip) |
| Shell and routes | `web/src/tally/Shell.tsx`, `web/src/tally/routes.ts` |
| Older styles still used by pages hosted inside the new screens | `web/src/styles/app.css` (old token names are aliased onto the new ones) |

## Colour

| Token | Light | Dark | Use |
|---|---|---|---|
| `--ground` | `#ffffff` | `#0b0b0b` | Page |
| `--ink` | `#0b0b0b` | `#f4f4f4` | Text, primary buttons, strong rules |
| `--ink-2` | `#454545` | `#bdbdbd` | Secondary text |
| `--ink-3` | `#6a6a6a` | `#909090` | Labels, quiet text |
| `--line` | `#e4e4e4` | `#262626` | Hairlines |
| `--line-mid` | `#c9c9c9` | `#3d3d3d` | Field borders |
| `--line-strong` | `#0b0b0b` | `#f4f4f4` | Section rules, the selected marker |
| `--fill` | `#f4f4f4` | `#161616` | Selected row, active tab, hover |
| `--faint` | `#c9c9c9` | `#3d3d3d` | Steps not reached, "found only" lines |
| `--signal` | `#d83a00` | `#ff7a45` | Text that means "needs you" |
| `--signal-fill` | `#ff4d00` | `#ff5a14` | Fills that mean "needs you" (Today badge, held step, held strip line) |
| `--fail` | `#b3001e` | `#ff6b7f` | A true failure, and destructive buttons |

**The one colour rule:** orange means "this needs the owner" and nothing else. Success and neutral states are black, white and grey. Dark mode is the same layout with the tokens swapped; with no choice saved, it follows the device.

## Type

- **Geist** for everything. **Geist Mono** for small figures that are data (counts in the rail, table scores).
- Times and money use Geist with tabular figures (`.t-fig`): mono punctuation reads gappy ("11 : 42").
- Scale: page title 28/700 at -0.03em; panel heading 21/700; question 19/600; section heading 14/600; body 15/400; small 13.5; label 12.5.
- Both fonts are bundled through `@fontsource-variable/geist` and `@fontsource-variable/geist-mono`; nothing loads from the network.

## Shape and space

- Radius 4px on controls, 3px on tags. Nothing rounder.
- No cards. Sections are separated by hairlines and space. One lifted box per screen at most: the letter in the Applications panel, the drafted reply in the Inbox pane.
- Columns divide with 1px hairlines and 28px of space each side.
- Buttons 36px (30px small). Primary is solid ink, default is an ink outline, quiet is a grey outline. One primary per view.
- Stop everything sits alone at the bottom of the rail.

## The shell

- A 208px text-only rail: the logo, six tabs, then the run state, the next application time, Light/Dark mode, Lock, and Stop everything at the very bottom. The active tab has the fill and a 2px ink bar. The Today count is an orange block when anything needs the owner.
- Under 720px the rail becomes a top bar (logo, run state, Stop, Settings) and a five-tab bottom bar.
- Old pages a tab still hosts show as sub-tabs above them, with a way back to the tab's own screen.
- Every old address redirects to its tab and keeps its parameters (`scripts/checks/a10-ui.ts`).

## Screens

| Tab | What it shows |
|---|---|
| **Today** | The count strip (one line per job found today, taller means further, orange when held for the owner), the needs-you queue with the first item open, jobs in progress with their steps, spend and recent events. When nothing runs, one line says why and offers the fix. Read model: `GET /api/today`. |
| **Applications** | One table of every job that passed the checks: role, progress, match, now in words. Filters All, Needs you, Sent, and a Skipped list with reasons. Board keeps the stages board. A row opens the panel: Why, Letter and CV, Form, History. Read model: `GET /api/applications/table`. |
| **Campaigns** | The list beside one open campaign: its state in a sentence, a four-figure summary, tabs Settings, Reports, Sources. |
| **Inbox** | Replies with the mailbox state and a reading pane; Follow-ups; Interview prep. |
| **Profile** | CV and facts under the truth lock, Answers, Voice, Links, Skills. |
| **Settings** | Claude and budget, Email, Sources, Forms, API and agents, System. Every section is a heading on the left and controls on the right. |

The setup wizard is its own full-screen flow: the logo, the theme switch, and the ten steps.

## The count strip

Heights: found 22px, scored 46, picked 62, written 76, sent and held 96. Widths are drawn for a 1150px strip and thin to 60% on narrow screens. Lines are spaced by order found, so the time labels under it are read from the jobs at those positions. Every line past "found" names its job on hover and opens it; keyboard users get the same links as a list that appears when they tab into it.

## Accessibility

- Focus ring: 2px ink, 2px offset, everywhere.
- Body text is at least 4.5:1 in both themes.
- Steps always come with the state in words; the strip's totals are its text alternative.
- Reduced motion turns transitions off.

## Checking a screen

- `node scripts/dev-sample.mjs --demo` runs the app on a made-up day (`scripts/demo-seed.ts`) on ports 4417 and 5417. It refuses to touch a real data folder.
- Look at every screen at 1440, 1024, 768 and 390 wide, in both themes.
- `npm run selfcheck`, then `npm run build && npm run ui-smoke`.

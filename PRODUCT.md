# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Early-career software developers and students looking for a first or second tech job, often outside the US and EU, applying remotely. The first user is the owner. They run the app on their own laptop and leave it working for days; they check in a few times a day, on the laptop or a phone, for a few minutes at a time. Later users arrive from the open-source repository and see the interface for the first time in a screenshot.

## Product Purpose

A local-first, open-source job-hunting agent. It scouts postings, filters and scores them against the owner's CV, writes a tailored CV and letter for each chosen job, fills the employer's own application form or sends the email, tracks replies, and prepares the owner for interviews. Success is interviews landed, not applications sent.

## Positioning

It does the applying itself and refuses to lie: a code-level fact check blocks any claim that is not in the owner's CV, it never solves CAPTCHAs, and it never automates logged-in LinkedIn or Indeed. Everything runs on the owner's machine and they pay only for the Claude usage.

## Operating Context

- Runs unattended as campaigns ("remote junior React roles, up to 15 a day, $20 budget").
- Most of the owner's time in the interface is spent on things only they can do: answering a form question Bureau could not answer honestly, tapping a CAPTCHA on a form that is already filled, approving or editing a draft, reading a reply.
- The rest is checking: what did it do, what did it skip and why, what did it cost.
- Current navigation has 15 items (Overview, Campaigns, Pipeline, Questions, Inbox, Digests, Jobs, Studio, Dispatch, Forms, Learning, Sources, Profile, Agents and API, Settings). The owner finds it cluttered and wants related things brought onto one page.

## Capabilities and Constraints

- Web UI served locally (React 19 + Vite), also installable on a phone.
- Light and dark themes are both required.
- States a job moves through: found, filtered, scored, picked, writing, written, filling, sent, needs you, skipped, failed.
- Every skip carries a plain-language reason; the interface must be able to show it.
- Terminology the owner uses: campaign, needs you, rehearsal, truth lock, answer bank, voice bank.

## Brand Commitments

- The owner asked for a completely new design, a new name and a new logo (19 November 2026) and chose the monochrome direction with the working name "Tally" on 21 November 2026 (see `docs/build/TALLY-PLAN.md`). The cream-and-crimson look is retired when the redesign ships. The name is a working name, not final.
- Requested character: clean, modern, minimal.
- Plain, honest voice. No hype.

## Evidence on Hand

- Real usage numbers exist only in the owner's local database and private reports. Do not publish them, or put them in screenshots or the README, without asking the owner.
- Demo profile and demo companies exist in `fixtures/` for screenshots; renders must use made-up people and companies, never the owner's data.
- No testimonials, press or user counts exist; none may be invented.

## Product Principles

1. What needs the owner comes first; everything else is a glance.
2. Every decision the agent made can be opened and read in plain words.
3. Honest numbers, including the unflattering ones.
4. Fewer places to look: one page per kind of question.
5. Quiet by default; the work happens in the background.

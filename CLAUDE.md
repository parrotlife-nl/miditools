# Miditools

Project instructions for Claude Code. This file is loaded automatically at the
start of every session in this folder.

## Overview

Miditools: a family of browser MIDI tools (Score, Analyzer, Practice, Timing, Librarian, Toolbox, Profiles) in one repository and one site (TypeScript + Vite). Today it contains Score (live MIDI or MIDI files to editable notation, Verovio for engraving). Static site deployed to Cloudflare Workers by GitHub Actions.

## Specs

- Start with `docs/Miditools — Core and conventions.md`: it governs everything the tools share, and wins where a tool proposal disagrees.
- `docs/Miditools — Overview proposal.md` for the big picture; one `docs/<Tool> — Proposal.md` per tool (Score's is `docs/Score — Proposal.md`).
- How the work is organised (sessions, workstreams, waves, setup): `docs/Miditools — Build plan.md`.
- UI design: `DESIGN.md` (tokens, shell, components); `docs/ui-conventions.md` (patterns, keys, words, per-tool changes).

## How this project runs

The whole project is built by Claude Code sessions, one per workstream, coordinated by a PM session. Nobody reviews or approves during development. Everything happens in GitHub.

- **Your issue is your memory.** Each workstream has one GitHub issue. At the start of a session and whenever you are messaged, read your issue and its latest comments, then `git log --oneline -10`. Write progress, decisions and questions there, never in this file or in the specs.
- **Issues are the only real channel.** Everything goes in an issue comment starting with `To <workstream>:`. A direct session message (sessions are named `miditools-<workstream>`) only points to it: "To core: see #8, latest comment". Never act on a direct message alone; read the comment it points to, which is the current version.
- **Report to the PM** the same way when you open a pull request, finish a milestone, need something from another workstream, or are blocked. Don't wait to be asked.
- **Write tersely between sessions:** facts, numbers, links, no pleasantries or recaps. Only text meant for The Boss is in full sentences.
- **Decide within the specs yourself.** Record each decision in your issue in one line with its reason. A decision that changes something shared (the Core spec, a `packages/` interface, a file format, a threshold, or any rule that changes a verdict) goes to the PM issue before the pull request.
- **Keep issues slim:** one per workstream, plus The Boss's issue (#58) for everything The Boss must do. Split one only when several sessions must work on the same thing; that thing then belongs in a package and goes under the Core issue.

## Ownership

| Area | Owner |
| --- | --- |
| `packages/core`, `packages/notation`, `packages/ui`, `profiles/`, CI, build and deploy config | Core session |
| `apps/<tool>` | That tool's session; never edit another tool's folder |
| `docs/`, this file, issues and labels, merging pull requests, the hub repository | PM session |

Need something in a package? Ask Core (`To core:` in the Core issue). Until it lands, keep a local version in your own app folder (Core spec §3), written as if it already lived in the package: same names and signatures. Never wait idle for it.

- **Moving code into a package:** the package change lands first, with its tests. The tool then switches to it and deletes its local copy in its own pull request right after. A local copy waiting for that switch is not a compatibility shim.
- **Before Core builds a shared version** of something a tool already has (a component, a simulated device), the tool's owner posts in the Core issue what its version does: keys, gestures, labels, test needs. Core's version covers that list or says why not, and the tool updates its real-gear checklist in its switch pull request.
- **A shared change may update its callers** in other tools' folders, with an OK from each owner as a comment on the pull request. A model change in a package lists the callers to update in its pull request, and a new dimension (a voice, a port) is a required parameter, never a default, so the compiler finds every caller.

## Git and pull requests

- Every session works in its own git worktree, `../miditools-<workstream>`, on branches named `<workstream>/<topic>`. Never touch another session's worktree; never commit to `main`.
- That base worktree stays where it is. Every extra worktree (a second topic, a subagent, a review) goes inside the main checkout, in `.worktrees/<name>`, which git and the project's tools ignore (`npm run check:worktrees` verifies this); `__probe__` is reserved for that check. Remove an extra worktree as soon as its pull request merges or its review ends.
- Small pull requests, one topic each, always against `main`: never stack a pull request on another; wait for the lower one to merge. Keep a branch current by merging `main` into it, never by rebasing: force pushes are denied, and squash merges keep `main` linear anyway. Only the branch's owner updates it, and fetches first.
- **Merging is automatic:** the merge queue merges a pull request once CI is green and the PM has approved it. The PM approves after the PR preview is smoke-tested and an independent review subagent has approved on the PR; the PM decides, it doesn't babysit merges.
- **Wait cheaply:** to wait for a merge or a deploy, run a background `gh` command that ends when it happens, instead of checking on a timer.
- **Push only after a green `npm run verify`** (typecheck, unit tests, build, and Playwright exactly as CI runs it; it stops at the first failure). Never chain steps with `;` before a push.
- Commit with the GitHub noreply address, never a parrotlife.nl alias.

## Subagents

Use subagents to keep the main session's context small: one builds, one tests (unit tests, plus Playwright against the simulated ports and fixtures), and one reviews independently: it has not seen the work being produced and checks the result against the spec. The main session plans, coordinates and reports.

- Every brief says: "If you can't reach a source or can't do the job, stop and report; never invent values." and "Never edit outside <the folders this task owns>."
- Re-checks after a review go back to the same reviewer, which still has its findings and repros.
- Use the smaller models for docs, simple tests and re-checks; the larger model builds and reviews.

## Quality rules

- **A regression test fails without the fix.** Show it, by running it against the old code.
- **Expected values are written by hand,** never taken from the code under test.
- **Opt-in features keep the old output byte-identical:** with the feature off, prove the output equals golden files made on `main`.
- **Guessing features start from written cases:** key detection, tempo estimation and similar get 10–15 musical cases with the expected result in the spec or the issue before any code; they become the tests.
- **Tests never wait on real time;** use the virtual or accelerated clock.
- **Tests build their own inputs** (a stripped-down profile, not the live one) and assert behaviour, not wording another package owns. Shared UI parts offer a supported test hook instead of tools reaching into internals.
- **Known gaps stay visible** as `test.todo` with the reason; never loosen a tolerance to make a test pass.
- **Clean up after yourself:** remove listeners on page-lifetime objects; start dev servers only through the preview tool; run your workstream's Playwright on its own port (build plan §1).
- **State only what was checked.** Claims in pull requests, issues and checklists come from a test, a run or the code. Checklist steps quote on-screen text from the source or a Playwright run, and their numbers are worked out from the code.

## Files from The Boss

Files The Boss supplies (songs, manuals, recordings) go in the git-ignored `private/` folder and are used locally only. A committed fixture is always a small synthetic file built to have the same traits.

## needs-the-boss

The Boss can help at the very beginning (setup) and at the very end (testing on real machines). The Boss sleeps a lot and might be drunk: don't rely on The Boss.

- Think twice before asking. Can you do it alone? (A browser is logged in to GitHub and Cloudflare; there are scripts, simulated ports and fixtures.) Can the task be reshaped so it doesn't need The Boss? Can the work carry on around it?
- If The Boss is still needed: use The Boss's issue (#58, labelled `needs-the-boss`), the only place The Boss reads. Each workstream keeps **one comment there and edits it**: open asks at the top (numbered steps, at most 10 minutes each), then its real-gear checklist in test order. Continue with other work; never block on it. Workstream issues never carry that label.
- Never write the owner's real name in issues, comments, code, docs, commits or pull requests. Where a reference is unavoidable, write "The Boss".

## Usage limits

The plan's usage limits (5-hour and weekly) are shared by every session, the PM included.

- **The PM stops everyone at 98 %** of either limit, so that every session, the PM too, can save its state before the hard limit. The PM reads usage on every wake-up, and every 15 minutes once a limit is above 90 %; a session that sees 98 % or more itself (Claude Code shows percent used and the reset time) stops and tells the PM.
- **Stop:** when you get "To all: usage stop" or see 98 %: finish the current step only if you can commit it within a minute. Otherwise commit the partial state to your branch (never `main`) and write in your issue where it stops and what comes next. Stop your running subagents, start no new ones, and end your turn.
- **Restart:** before stopping itself, the PM schedules a one-shot wake-up in its own session for 5 minutes after the reset. When it fires, the PM continues and sends every stopped session "To all: usage restart"; a session that doesn't answer is started again with its kickoff prompt and continues from its issue.
- Until the restart nobody works around the limit: no new sessions, no extra usage.

## Done for a workstream

- The spec's acceptance criteria pass with simulated ports and fixtures, including a Playwright test of the tool's main flow.
- It is deployed to production.
- Each user goal in the tool's spec has an end-to-end test with a large, real-size file.
- The step-by-step real-gear checklist is in your comment in #58, updated for everything that has gone live. These tests never block other work; findings come back as comments starting with the workstream name and are fixed in a follow-up.
- When the PM reports 95 % of the weekly usage limit, bring your #58 comment up to date.

## Conventions

- Platform: Windows 11, Claude Code desktop; the machine is always on. Sessions run without remote control, so scheduled wake-ups and loops work.
- PowerShell breaks quoting in `gh` commands that filter JSON: put anything beyond a simple command in a small Node script in `scripts/`.
- Keep sessions cheap: read only the spec sections your task needs; search before reading; read large files in ranges.
- Code comments say why, not history.
- **No backward compatibility**, in code or docs. Change every caller in the same pull request instead of keeping shims, aliases, deprecated paths or fallbacks; no migrations of old saved data or files (another schema version is refused with a clear message). Docs describe the current design only: no change logs, "formerly", or "was X".

## Commands

- `npm run dev` — dev server on http://localhost:5173 (pick "Demo sequencer (simulated)" as input to test without hardware)
- `npm test` — vitest (MusicXML tests use jsdom)
- `npm run build` — tsc + vite build to dist/
- `npm run check:licenses`, `npm run check:dist` — CI gates
- `npm run test:e2e -- --port <n>` — Playwright, on your workstream's port (build plan §1)
- `npm run verify -- --port <n>` — everything CI checks, Playwright on your workstream's port (build plan §1), stopping at the first failure; run before every push
- `npm run check:worktrees` — worktree layout; `npm run clean:worktrees -- <workstream>/` removes your extra worktrees whose pull request has merged (without a prefix it only lists them)
- Verovio is loaded at runtime from public/vendor/verovio (copied unmodified from node_modules/verovio/dist; LGPL — keep it a separate file).

## Deploy and hub

- Deploy is automatic on push to `main` (`.github/workflows/ci.yml`: checks, build, `wrangler deploy` with the repo secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`). Never deploy by hand. Pull requests get a preview URL.
- After creating, deploying or moving this project: the PM updates `projects.json` (and `vault-notes.json`) in the hub repository.

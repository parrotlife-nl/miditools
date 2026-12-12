# Miditools — Build plan

Dec 11, 2026 · Build baseline

*How Miditools is built: by Claude Code sessions, one per workstream, coordinated by a PM session, without anyone in the loop during development. What to build is in* Miditools — Core and conventions *and the tool proposals; this document covers who builds what, in which order, and how the sessions work together. Status is never kept here: it lives in the workstream issues.*

## 1. Sessions and workstreams

| Session | Owns | Starts |
| --- | --- | --- |
| **PM** | Issues and labels, merging pull requests, `docs/` and `CLAUDE.md`, the shared contracts (Core spec), the hub repository, keeping every session busy | Setup |
| **Core** | `packages/` (`core`, `notation`, `ui`), `profiles/`, CI, build and deploy config, the spike page, the foundation refactor including moving Score to `apps/score` | Setup |
| **Analyzer**, **Timing**, **Toolbox** | `apps/analyzer`, `apps/timing`, `apps/toolbox` | Wave 1, after the foundation |
| **Practice**, **Profiles**, **Score** (phases 2–3) | `apps/practice`, `apps/profiles`, `apps/score` | Wave 2 |
| **Librarian** | `apps/librarian` | Wave 3 (needs the SysEx sandbox from Profiles) |

- **Size the team to the weekly usage limit, not the 5-hour one.** Five sessions with reviewers use a full weekly limit in about 12 hours. Default: **three sessions at once** (PM, Core and one tool session), started right after a weekly reset; the PM adds a tool session only when the weekly limit leaves room for it. When a tool session finishes, the PM starts the next one from the waves above.
- **Features that touch the same files** (in one tool or one package) are built one after another, or after a small refactor that gives each feature its own file and a short hook point. Never in parallel.
- **Playwright ports**, one per workstream so test runs never collide: Core 4310, Score 4320, Analyzer 4330, Practice 4340, Timing 4350, Toolbox 4360, Profiles 4370, Librarian 4380.
- Wave order is a default, not a rule: the PM may move a tool forward when its dependencies are ready (Practice needs `notation` stable; Profiles needs the profile API; Librarian needs Profiles' SysEx sandbox).
- After the foundation, Core keeps running: it serves package requests from the tool sessions and owns every shared change.

## 2. How the sessions work together

- **One issue per workstream**, labelled `workstream`. It holds the plan (short), progress, decisions with their reasons, and messages. Issues are split only when several sessions must work on one thing; that thing then belongs in a package and goes under the Core issue.
- **The PM starts the sessions:** Core at setup, and each tool session when its wave begins, with the kickoff prompt (§5). Sessions are named after their workstream (`miditools-pm`, `miditools-core`, `miditools-analyzer`, …) so they can find each other.
- **Issues are the only real channel.** Everything is an issue comment starting with `To <workstream>:`. A direct session message only points to that comment ("To core: see #8, latest comment"), so messages that arrive late or cross each other can't carry stale instructions.
- **Sessions report to the PM** the same way when they open a pull request, finish a milestone, need something from another workstream, or are blocked; they don't wait to be asked.
- **The Boss's issue (#58)** is the only place The Boss reads: one comment per workstream, edited in place, with open asks first and the real-gear checklist after.
- **One wake-up:** only the PM has a recurring scheduled task, every hour (plus a 15-minute usage check while a limit is above 90 %, see Usage limits). No session runs under remote control, which stops scheduled tasks and loops from running. On each wake-up it reads every workstream issue, answers questions, settles interface questions, approves pull requests that are ready, messages any session that is stalled (no activity for three hours), has an open question, or must merge `main` after a merge, and starts the next tool when a slot frees.
- **Usage limits:** the PM reads the plan's usage on each wake-up, and every 15 minutes once a limit is above 90 %. At 98 % of the 5-hour or weekly limit it sends every session "To all: usage stop", schedules a one-shot wake-up in its own session for 5 minutes after the reset, and stops itself; when that fires it sends "To all: usage restart". Sessions that see 98 % between checks stop on their own (rules in `CLAUDE.md`, Usage limits).
- **Fallback:** a session that doesn't answer a message (closed, crashed, out of context) is started again by the PM with its kickoff prompt; its issue holds everything needed to continue.
- **Shared contracts:** a change to the Core spec, a `packages/` interface, a file format, a threshold or a judging rule is proposed in the Core issue. The PM decides and updates the Core spec; Core implements; the PM tells the affected sessions.
- **Merging:** GitHub's merge queue merges with squash once CI is green and the PM has approved. The PM approves after the PR preview has been smoke-tested and an independent review subagent has approved on the PR. Nobody merges by hand.
- **Keep the PM's context lean:** short reports, no relaying of whole messages; the PM reads issues instead of being told what's in them.
- **Labels:** `workstream`, `blocked`, `needs-the-boss`.

## 3. Phases

**0. Setup.** First The Boss's checklist (§4.1), done before any session starts. Then the PM and Core (§4.2). Core builds the automated spike first, so it can run while The Boss is still around.

**0b. Specs ready for building** (PM, before each tool starts):

- three or four **user goals** per tool in plain words ("take the drums out of a song and play them on my drum machine"), each to become an end-to-end test with a large, real-size file;
- for every guessing feature (key detection, tempo estimation, chord recognition, loop length), 10–15 **musical cases** with the expected result;
- each tool's **test-device needs** (simulated clocks, followers, SysEx devices, what they must be able to do), collected by Core before it builds the simulations;
- **real-device sources**: only devices whose documents are openly published or that The Boss has put in `private/manuals/`.

**1. Foundation** (Core). Core spec §11, step 1: rename, restructure into `packages/` and `apps/`, add the scheduler, simulated ports, precision self-test, statistics and verdict tables, profile API with General MIDI and the author's devices, grand staff, and the test fixtures in the shared convention. Acceptance: Score works as before at `/score`, all existing tests pass, Playwright covers Score's main flow, and production deploys from the new layout.

**2. Shared spike** (Core). The spike page at `/spike` runs the checks in Core spec §10 and exports the results as a file. Playwright drives the installed Chrome and Edge against the real MIDI ports, so The Boss only connects the loopback cable and the devices once; Firefox is run by hand only if its Web MIDI add-on prompt can't be automated. The same run records a minute of raw MIDI from every device, playing the patterns The Boss really uses, into `private/recordings/`: those recordings become the model for the simulated devices and, as small synthetic copies, test fixtures. The results go into the Core spec (cross-origin isolation, thresholds, folder access). Tools don't wait for the spike: they start on the defaults in the Core spec and adjust when the results land.

**3. Tools** in waves (§1). Each tool session follows its proposal and the "Done" rules in `CLAUDE.md`.

**4. Real-gear tests** (The Boss, at the end). Each tool keeps its checklist in its comment in #58. The tests never block other work; findings become comments and are fixed in a follow-up.

## 4. Setup checklist

### 4.1 The Boss, before any session starts

One sitting, about an hour.

- [ ] Wait for a fresh weekly usage limit.
- [ ] Log in, in the Claude Code desktop app's built-in browser, to GitHub and Cloudflare.
- [ ] Secrets: Claude opens each GitHub secret page (or a secure form); The Boss types or pastes the key there directly. No clipboard hand-offs through shell commands.
- [ ] Manufacturer documents behind licence terms (KORG, Roland): download them, accepting their terms personally, into `private/manuals/`.
- [ ] Connect the loopback cable and every device that will be recorded or tested, and leave them connected.
- [ ] Start the PM session (§5) with automatic approvals on and remote control off.

### 4.2 PM and Core

- [ ] Cloudflare: Worker, custom domain, an API token limited to deploying Workers on this account; repository secrets set (§4.1).
- [ ] Branch protection on `main`: CI checks required, branches up to date, no force push; **merge queue** on, squash merge.
- [ ] Labels, one issue per workstream (PM, Core, and the tools of the first wave), and The Boss's issue.
- [ ] `.claude/settings.json`: allow npm, npx, node, git, gh and Playwright; deny `wrangler deploy`, pushes to `main` and force pushes.
- [ ] Scripts: `npm run verify` (stops at the first failure), `npm run test:e2e -- --port <n>`, `npm run clean:worktrees`, and Node scripts for `gh` JSON work.
- [ ] Playwright with Chromium in CI, run exactly as `verify` runs it locally (window size, timeouts).
- [ ] PR previews: `wrangler versions upload` in CI for pull requests, with the preview URL posted on the PR.
- [ ] Test fixtures in `tests/fixtures/`, checked against Core spec §5.5, each set with its `CONVENTIONS.md`.
- [ ] Every export a tool writes (raw runs, sessions) also exists as `.zip`, so it can be attached to a GitHub issue.
- [ ] Hub repository: `projects.json` updated.

## 5. Prompts

**PM kickoff:** "You are the PM session of Miditools (miditools-pm). Read `CLAUDE.md` and `docs/Miditools — Build plan.md`. Check that The Boss's checklist (§4.1) is done; anything missing goes in one short message. Create your issue, start the Core session, run §4.2 with it, prepare each tool's spec (§3, 0b) before the tool starts, start the tool sessions wave by wave within the usage budget, and set up your hourly wake-up."

**Workstream kickoff:** "You are the <workstream> session of Miditools. Your issue is #N. Read `CLAUDE.md`, the Core spec and `docs/<Tool> — Proposal.md` (only the sections you need). Create your worktree, post a short plan in your issue, then build with subagents (brief template in `CLAUDE.md`). Your Playwright port is in §1. Report to the PM in your issue, with a direct message that only points to the comment. Wait for merges and deploys with a background `gh` command."

**PM wake-up** (hourly scheduled task): "Wake-up: read every workstream issue and open pull request, approve what is ready, answer questions, message stalled sessions, and start the next tool if a slot is free."

# AutoResearch for Pi Roam — high-level design

**Status:** engine, tools, server and dashboard implemented; see "Implementation status" below for the gaps  
**Plugin:** `mobrienv.autoresearch`  
**Upstream reviewed:** `davebcn87/pi-autoresearch` 2.4.0 (npm registry; GitHub `main` at `da4de3e`)  
**Target machine:** This device

## Implementation status

Implemented: the vendored pure engine (`engine/`), the `METRIC` contract, the marginal confidence score and the
keep/discard/crash/checks_failed verdict, the `mobrienv.autoresearch.session` thing with its server facet and
read-only projection, the five agent tools (`autoresearch_session_start`, `autoresearch_plan`,
`autoresearch_experiment_set`, `autoresearch_experiment`, `autoresearch_status`), the plan's prompt section, and the
session dashboard with pause, resume, refresh and clear. Tests cover the ported engine, the verdict, an end-to-end
attempt in a disposable git repository, the server over real logs, the plan's text and bound, the agent's own start of
a session and its plan, and the page.

**Agent-driven setup (settled).** The person only asks the agent to start AutoResearch: the agent makes the session
thing in its own session, points it at the folder the session works in (or one it names on This device), sets the
metric and limits, and turns the loop on, in one call (`autoresearch_session_start`). A step a person would do by hand
that the agent can do through its tools is the agent's to do; the setup sheet in §6 is therefore not a person's form,
and the dashboard is for following and steering a run.

**The plan (settled).** Upstream's create step is a skill that has the agent write `.auto/prompt.md` and the harness
before the first attempt. Here `autoresearch_plan` does it: the playbook's headings are upstream's, filled from what
the agent knows and the session's settings (secondary metrics included), with `.auto/measure.sh` and `.auto/checks.sh`
written when the agent gives them and existing files kept unless `replace` is true. The plan says the first attempt
changes nothing, so it is the baseline. `.auto/prompt.md` is read into the agent's context before
every request (bounded), so the plan is there at the start of a session and again after compaction. No human
confirmation gate: upstream has none either.

Still open, as documented in `../README.md` ("How it differs from upstream pi-autoresearch"): the session-tree rewind
mapping (`/tree`, `/fork`, `/resume`), compaction cadence and pause-on-manual-compaction, the before/after hooks, the
`/autoresearch` command set and terminal shortcuts, the finalize/hooks skill files and `finalize.sh` branch grouping,
the `autoresearch/<goal>-<date>` working branch upstream's create skill makes, the export dashboard, and the compact
composer overlay. The safety decision in §5 is settled: the attempt ref is saved and the code tree reverted without
`git clean`, so untracked user files are never deleted.

## 1. Product intent and migration decision

Port the **full `pi-autoresearch` engine** into Pi Roam, including its experiment execution, persistence, recovery, git behavior, commands, skills, and dashboards. The goal is feature and behavioral parity with the upstream project, not merely a browser view of its log.

“1:1” means:

- the same experiment tools and their configuration, metrics, objectives, hypotheses, and results;
- the same lifecycle: start, run, keep, discard, crash, checks-failed, pause, resume, finalize, clear, and recovery;
- the same single-metric and Pareto behavior, timing, confidence, tips, hooks, and compaction rules;
- the same `.auto/` files, JSONL mirror, attempt refs, frontier branches, and finalize workflow;
- the same create/finalize/hooks guidance, expressed through Pi Roam's worker prompts, tools, commands, and UI.

It does **not** mean importing terminal-Pi's `ExtensionAPI`, TUI widgets, terminal keybindings, or session-manager calls unchanged. Those are host boundaries and must be replaced with Pi Roam's worker, Durable, transcript, command, and page APIs.

### Non-goals

- No silent installation, upgrade, sudo, or background agent loop on plugin load.
- No runtime dependency on terminal Pi or its `~/.pi/agent` extensions and skills.
- No replacement of the Pi Roam transcript or composer.
- No benchmark overfitting, hidden metric changes, or automatic deletion of user work.
- No remote service or telemetry; experiment data stays on the selected machine.
- No claim that terminal-Pi source is drop-in compatible with Pi Roam.

## 2. Upstream inventory and host boundary

The reviewed upstream extension is roughly 7,400 lines plus three skills. Its host-independent logic is valuable; its terminal host integration is not directly reusable.

| Upstream area | Pi Roam destination | Port approach |
|---|---|---|
| `loop.ts` | `engine/loop.ts` | Reuse the pure lifecycle state machine and its tests; feed it events from Durable run/generation hooks. |
| `jsonl.ts`, `projection.ts`, `pareto.ts`, `timing.ts`, `tips.ts` | `engine/` | Reuse the pure parsing, projection, Pareto, timing, confidence, and coaching logic where possible. |
| `index.ts` | `worker.ts` plus focused engine modules | Replace `ExtensionAPI`, `ExtensionContext`, `pi.exec`, `pi.appendEntry`, TUI widgets, and terminal commands with Roam worker APIs. |
| `session-log.ts` | `contract.ts`, `worker.ts`, `.auto/log.jsonl` | Declare Roam entry kinds and use Durable's append-only transcript/fork-aware history; retain the JSONL mirror and legacy readers. |
| `attempts.ts` | `engine/attempts.ts` | Keep git attempt/ref behavior behind an injected process runner; adapt execution to the session's machine environment. |
| `hooks.ts` | `worker.ts` and engine hook module | Run before/after scripts through the worker environment and deliver their steering output through Durable. |
| `compaction.ts` | `worker.ts` and engine compaction module | Translate compaction thresholds and summaries to Durable's compaction/run hooks; preserve pause-on-manual-compaction behavior. |
| `commands.ts`, `shortcuts.ts` | Roam commands and preferences | Port `/autoresearch` subcommands to Roam's command system; use Roam keys/preferences rather than terminal shortcut files. |
| terminal widget and fullscreen dashboard | `web.tsx` | Add a composer control, compact session overlay, full dashboard, and configuration view using Roam page extension points. |
| `skills/autoresearch-*` | worker prompt sections and Roam commands | Port the guidance into the plugin; do not read terminal Pi's skill directory. Optional Roam skill files can be provided separately. |

The upstream npm package is a **reference and compatibility baseline**, not a required runtime dependency. The plugin will vendor or port the needed source under its MIT license with notices. A terminal-Pi installation is not needed to run the Roam engine.

### The one important host difference

Upstream stores custom entries in terminal Pi's session tree and relies on `/tree`, `/fork`, and `/resume` to rewind and switch experiment history. Pi Roam uses Durable conversations, head markers, and fork-aware entry history, with subagent/fork concepts rather than the same terminal commands.

The port must define an explicit mapping before claiming exact parity:

- use Durable entry kinds and head/fork history for config/run/ignore records;
- preserve the `.auto/log.jsonl` mirror and its legacy layout;
- map experiment branches to the closest supported Roam conversation/fork operations;
- document any terminal command or rewind behavior that cannot be reproduced exactly, rather than silently dropping it.

This is host-adapter work, not a reason to fall back to a dashboard-only bridge.

## 3. Architecture

```text
┌──────────────────────────── Pi Roam browser ────────────────────────────┐
│ Composer button: AutoResearch                                           │
│ Compact overlay: state, primary metric, current run, pause/resume       │
│ Full dashboard/config: metrics, Pareto, history, logs and actions       │
└───────────────────────────────┬────────────────────────────────────────┘
                                │ page contracts / live state
┌───────────────────────────────▼────────────────────────────────────────┐
│ server.ts                                                               │
│ • plugin/runtime status and read-only projections                       │
│ • optional local export endpoint and dashboard assets                   │
│ • no hidden installation or background execution                        │
└───────────────────────────────┬────────────────────────────────────────┘
                                │ machine environment / durable work
┌───────────────────────────────▼────────────────────────────────────────┐
│ worker.ts + engine/                                                     │
│ • complete experiment tools and lifecycle                               │
│ • benchmark/check process supervision and git operations                │
│ • Durable entries, hooks, compaction recovery, and continuation         │
│ • create/finalize/hooks guidance and live status                        │
└───────────────────────────────┬────────────────────────────────────────┘
                                │
┌───────────────────────────────▼────────────────────────────────────────┐
│ This device: project folder, .auto/, git, ported engine source          │
└────────────────────────────────────────────────────────────────────────┘
```

The engine should have a narrow host interface: process execution, durable entry writes/reads, run continuation/abort, compaction events, and prompt submission. The pure algorithm modules should not import terminal-Pi or TUI packages.

## 4. Full engine parity contract

| Capability | Required parity target |
|---|---|
| `experiment_set` | Single metric or 2+ objectives, units/directions, weights, regression floors, min deltas, segment/reset behavior. |
| `experiment` | Benchmark plus checks, full output logs, `METRIC`/`TIMING` parsing, keep/discard/crash/checks-failed decisions, bounded model output. |
| Lifecycle | Auto-start/resume rules, explicit pause, abort-as-pause, stop limits, clean continuation boundaries, and no silent restart after abort. |
| Pareto | Geo-mean knee and full frontier selection, crossover suggestions, frontier branch updates, and secondary regression tips. |
| Timing | Run/check/loop timings, named spans, longest-phase accounting, and historical timing display. |
| Persistence | Durable config/run/ignore entries plus `.auto/log.jsonl`, legacy flat-file reading, branch-aware mirror alignment, and compaction survival. |
| Git | Clean-code commits on keep, non-keep attempt refs, restore commands, frontier branches, and protection around uncommitted user work. |
| Hooks | Before/after script contract, stdin JSON, output steering, executable checks, and hook logging. |
| Compaction | Count/token thresholds, deterministic cadence, summaries, manual-compaction pause behavior, and retry/recovery rules. |
| Commands | create, off, pause, resume, finalize, clear, export, dashboard, config, help, and free-text start/resume. |
| Skills | Create setup, finalize grouping with approval, and hook authoring guidance without terminal skill discovery. |
| UI | Compact widget, full dashboard, config overlay, browser export, empty/loading/error states, and phone layout. |

Public tool names can be exposed under Roam's namespacing rules while retaining the upstream logical names and argument/result shapes. Compatibility tests should pin the exact wire contract rather than relying on visual similarity.

## 5. Session data and safety

The project folder remains the source of truth for durable experiment artifacts:

```text
.auto/
  prompt.md       objective, scope, constraints and learned rules
  measure.sh      benchmark command and METRIC output contract
  checks.sh       optional correctness gate
  log.jsonl       append-only experiment history mirror
  config.json     optional loop limits and working directory
  hooks/          optional before/after hooks
```

The Roam worker owns lifecycle state and writes through one API. The page receives a read-only projection; it never edits git or `.auto` directly. Existing `.auto` logs and legacy files must be readable without a destructive migration.

The initial tool contract includes the upstream operations and control operations:

| Tool / command | Purpose |
|---|---|
| `experiment_set` | Configure the objective, metric(s), benchmark, checks, and scope. |
| `experiment` | Run one measured attempt with description, hypothesis, and optional ASI. |
| `autoresearch_status` | Read current state, baseline, recent runs, and timing. |
| `/autoresearch pause` | Stop the autonomous loop without deleting history. |
| `/autoresearch resume` | Resume an existing paused session. |
| `/autoresearch finalize` | Stop and run the ported finalize workflow with approval. |
| `/autoresearch clear` | Clear the session log with the same paused/off semantics. |

### Safety rules and a parity caveat

Upstream's `restoreLastKeptCode` uses `git reset`, `checkout`, and `git clean -fdq` (with `.auto` and legacy-file exclusions). A literal port can therefore remove untracked user files. Full literal parity and “never discard uncommitted user work” cannot both be guaranteed; the Roam default should save the attempt ref and require confirmation before any clean, or omit the clean as an explicit documented deviation. Decide this before enabling experiments.

- Preserve upstream behavior as the compatibility target; any Roam-specific approval or safety hardening must be an explicit, documented deviation.
- Require a clean or deliberately reviewed git state before an attempt that can commit or revert.
- Never discard uncommitted user changes; surface a conflict and stop.
- Keep full benchmark logs on disk, but return bounded tails to the model and UI.
- Treat `METRIC` output as untrusted data; validate names, units, directions, and numeric values.
- Require confirmation for finalize, clear, branch operations, and history rewriting where Roam's permission model exposes them.
- A pause/abort persists and never silently restarts the loop.

## 6. UI design

The mocks in [`../mocks/index.html`](../mocks/index.html) define three surfaces:

### Setup sheet

The setup screen explains the **full Roam port**, the upstream compatibility baseline, and the fact that no terminal-Pi package is required. It verifies the worker/runtime and initializes the plugin only after explicit confirmation. It distinguishes “port ready” from “session active”; it does not show a terminal installation as a substitute for Roam readiness.

### Compact session overlay

A small card above the composer, not a modal by default:

- status pill: `Off`, `Port needed`, `Ready`, `Running`, `Paused`, `Needs attention`;
- objective and primary metric;
- current run and elapsed time;
- best/result delta and a compact sparkline;
- **Pause/Resume**, **Dashboard**, and a setup/repair action when needed.

On a phone it collapses to a status chip and opens the dashboard as a sheet.

### Full dashboard and configuration

A responsive side pane or modal route over the current session:

- objective, metric direction, single-metric or Pareto mode;
- baseline, best result, confidence, and loop timing;
- metric chart and recent-run sparkline;
- filterable run table with status, commit, metric, description, and log link;
- pause/resume, config, finalize, clear, and export actions with confirmation;
- empty, loading, error, and no-experiments states.

The dashboard uses the same live projection as the compact overlay, so the two never disagree. The browser export is a view of the same projection, not a second engine.

## 7. Implementation sequence

1. **Vendor and inventory:** copy the reviewed upstream source and license/notices into the plugin's engine area; map every module and upstream test to its Roam destination.
2. **Pure engine:** port/reuse lifecycle, JSONL, projection, Pareto, timing, tips, paths, and compaction logic with host imports removed.
3. **Worker adapter:** implement the complete tools, process/git execution, Durable entries, hooks, continuation, abort, and compaction recovery.
4. **Commands and skills:** port all `/autoresearch` subcommands and the create/finalize/hooks guidance to Roam APIs.
5. **Page UI:** implement the composer control, compact overlay, full dashboard, configuration view, and optional export using Roam extension points.
6. **Validation:** port upstream unit tests; add Roam worker/component tests; run an opt-in end-to-end test in a disposable git repository; record explicit host-parity exceptions.
7. **Apply:** install this repository's folder source only after the design, parity tests, and safety review are approved.

The bootstrap the port settled on: the session thing's `make` is open to agents, and `autoresearch_session_start` makes
or reuses it with the session's own folder, so no person makes the thing or picks a folder. `autoresearch_plan` then
writes the playbook and the harness from what the agent knows, and `.auto/prompt.md` comes back into its context on
every request.

**Truthful keeps, baseline, noise, limits (settled).** A keep is a commit: the runner checks the repository and the git
author identity up front and refuses an attempt whose `git add`/`git commit` fails, so the log never claims a commit
that did not happen. The plan makes the first attempt an unchanged measurement, the baseline, and the baseline
benchmark repeats until its primary metric has three samples whose median is the baseline. A metric printed more than
once is the median of its samples; its spread is kept with the run and the noise floor is that spread and the median
of the segment's recent runs' spreads, the baseline left out. Reaching `maxIterations` pauses the session's mode, as
upstream's loop stops itself. A session thing holds one folder: another folder gets its own thing, so no log is
re-pointed.

## 8. Decisions to settle before coding the host adapter

- How exactly do terminal `/tree`, `/fork`, and `/resume` operations map to Durable conversation/forks in Roam? Any unavoidable difference must be listed as a parity exception.
- Should upstream's automatic git commits and `git clean` non-keep cleanup remain the default, or does Roam require per-run/person approval? Preserve the upstream default only if that destructive behavior is explicitly accepted; otherwise record the safety deviation.
- Should terminal-style keyboard shortcuts exist in Roam, or only the command palette and preferences?
- Which upstream version is the compatibility baseline: current 2.4.0 or a later reviewed release?
- What public plugin name should be used: `mobrienv.autoresearch` or another owner prefix?

The full port remains the target. These decisions concern the host boundary and safety policy, not a reduction to a dashboard-only implementation.

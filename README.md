# AutoResearch

A Pi Roam plugin that ports the [`pi-autoresearch`](https://github.com/davebcn87/pi-autoresearch) 2.4.0 engine into
Roam: one measured benchmark attempt at a time, an automatic keep/discard decision, a durable experiment log, git
commits and attempt refs, and a dashboard over the same projection the agent tools answer.

Upstream reviewed: `davebcn87/pi-autoresearch` 2.4.0, GitHub `main` at `da4de3e`. No terminal Pi installation is
needed and nothing is read from `~/.pi/agent`.

## What it does

- **`autoresearch_session_start`** — starts the whole thing from one agent call: it makes this session's
  **AutoResearch session** thing for the folder (reusing the one that already works in that folder; another folder
  gets a thing of its own), points it at the folder the session works in — or at `folder` when the agent names
  another on This device — sets the metric and limits, and turns the loop on. Nothing is set up by hand: a person asks
  the agent to start AutoResearch, and the agent does the rest.
- **`autoresearch_plan`** — writes the session's durable plan, `.auto/prompt.md`, from what the agent knows and the
  session's settings: objective, metrics, the secondary metrics it names, how to run, files in scope, off limits,
  constraints, what's been tried. It says the first attempt must change nothing, so its measurement is the baseline.
  Given
  `measure` and `checks`, it writes the benchmark (`.auto/measure.sh`) and the correctness gate (`.auto/checks.sh`) as
  well. A file already there is kept as it is unless `replace` is true. The plan is read back into the agent's context
  from `.auto/prompt.md` before every request, so the agent has it at the start of a session and again after
  compaction.
- **`autoresearch_experiment_set`** — sets the session's primary metric, its unit and direction, two or more objectives
  (weighted geo-mean knee, or the full Pareto frontier), the regression floor, the experiment limit and the time goal,
  and turns the loop on. The settings are appended to `.auto/log.jsonl` as a `config` entry, so the log says which
  metric its runs measured.
- **`autoresearch_experiment`** — runs `.auto/measure.sh` (or `command`) in the session's folder, then `.auto/checks.sh`
  when it exists, parses its `METRIC` and `TIMING` lines, decides `keep`, `discard`, `crash` or `checks_failed`,
  commits the code on a keep, saves a non-keep under `refs/autoresearch/attempts/<run>` and puts the code back on the
  last kept commit. In Pareto mode a keep also maintains `autoresearch/frontier/run-<N>` branches.
- **`autoresearch_status`** — reads the settings, the mode and the read-only projection: baseline, best, counts, the
  multi-objective summary and the most recent runs.
- **Dashboard** — the session thing's page draws that same projection (mode, primary metric, baseline, best, counts,
  objective table, recent runs) with **Pause**, **Resume**, **Refresh** and **Clear log**.
- **Engine** — the pure upstream modules are vendored under `engine/` with their MIT notice: paths, the JSONL reader and
  segment reconstruction, the projection, Pareto and geo-mean selection, timing, coaching tips, the lifecycle state
  machine, and git attempt handling. The `METRIC` contract, the marginal confidence score and the keep/discard verdict
  were extracted from upstream `index.ts` into `engine/metrics.ts`, `engine/confidence.ts` and `engine/verdict.ts`.

## Install and use

This repository is the plugin itself: the repository root is the folder Pi Roam loads.

```sh
cd /home/mobrienv/Projects/pi-roam-autoresearch
npm install --ignore-scripts
npm run check
npm test
npm run test:page
```

Install the folder source in a running Pi and roll it out (a deliberate step, not part of the build):

```sh
~/.local/bin/pi-roam plugin install /home/mobrienv/Projects/pi-roam-autoresearch --yes
~/.local/bin/pi-roam apply
```

Once it is applied, a session works like this:

1. A person asks the agent to start AutoResearch, saying what to optimize. They make no thing and pick no folder.
2. The agent calls `autoresearch_session_start` with the metric and objectives: that makes this session's AutoResearch
   session thing, pointed at the folder the session works in (or at the `folder` the agent names instead), and turns
   the loop on. It shows the thing to the person with `open`.
3. Before the first attempt the agent calls `autoresearch_plan`: the plan (`.auto/prompt.md`) records the objective, the
   files in scope, what is off limits and the constraints, and the benchmark (`.auto/measure.sh`) and its checks
   (`.auto/checks.sh`) are written when it gives them. The plan then comes back in the agent's context from the file.
   It calls `autoresearch_experiment` once per attempt and `autoresearch_status` to read where it stands. Calling start
   again reuses the session it made; calling plan again keeps the files that are there.
4. The person follows the run from the session's dashboard and pauses, resumes or clears the loop.

**Nothing has to be filled in.** A start's message to the chat is a canned prompt: what is known — the folder, the form,
the folder's defaults — is filled in, the rest reads `[to fill in: …]`. If the objective or the metric is still
missing the session starts anyway and the agent interviews the person (one or two targeted questions at a time, with a
suggestion) before it writes the plan. Nothing refuses for a missing metric.

**Per-folder defaults.** A folder can have its AutoResearch settings saved once, as a `mobrienv.autoresearch.folder-defaults`
thing: objective, metric, unit, direction, objectives, strategy, regression floor, experiment limit, time goal and
secondary metrics. A start in that folder — `autoresearch_session_start` or the Start form — uses them for every
field it leaves out (explicit arguments still win), so an agent can just start and the session is already set up. People
edit them in the defaults thing's view, agents with `autoresearch_defaults_set`; the same checks apply as for a
session's settings, and the folder must be on This device.

**A person's own start.** The session thing's page carries the same start as a form: folder on This device, objective,
primary metric with its unit and direction, an optional experiment limit and optional secondary metrics. "Start
research" sets the session and puts a plain message in this chat asking the agent to write the plan and the benchmark
(`autoresearch_plan`) and run the attempts (`autoresearch_experiment`). Both paths use the same session thing and the
same server methods; there is no second state model.

**Agent-driven setup.** Whenever the agent can do a step through its tools, the plugin makes it the agent's to do: no
person has to make the thing, choose a folder or fill in a form. The dashboard is for following and steering a run the
agent started, not for setting one up.

`.auto/` keeps upstream's layout: `prompt.md`, `measure.sh`, `checks.sh`, `log.jsonl`, `config.json`, `hooks/`. The
plugin writes `prompt.md` through `autoresearch_plan` and adds `.auto/logs/run-<n>.log`, the complete output of each
attempt, which is never committed.

## Limits and safety

- **This device only.** The benchmark, git and the log live on This device; the server facet reads
  `<folder>/.auto/log.jsonl` from this machine. A session working on another machine is refused, as with the Omarchy
  notification plugin.
- **No `git clean`.** Upstream's revert runs `git clean -fdq` and can delete untracked files. This port saves the
  attempt ref and resets and checks out the code tree, but never deletes an untracked file. Pass `clean: true` to
  `restoreLastKeptCode` to get upstream's behaviour back.
- **Nothing runs on load.** No installation, upgrade, background loop, remote service or telemetry. An experiment runs
  only when the agent calls the tool, and only inside the folder the session thing holds: the folder the session works
  in, or the one the agent named at the start.
- **Benchmark output is untrusted data.** `METRIC` names are bounded and prototype keys are refused; values must be
  finite; a missing or zero required metric is reported as a format problem without logging or touching git.
- **Bounded answers.** Full output stays in `.auto/logs/`; the model and the page get the last 10 lines or 4 KB. The
  plan reaches the context up to 16 KB, and says how much of `.auto/prompt.md` was left out.
- **What's Been Tried comes from the log.** The plan the agent reads has its "What's Been Tried" section rebuilt from
  `.auto/log.jsonl` on every request (run number, status, metric, description and the commit for a keep), bounded to
  the newest 12 runs; the agent's own notes in that section stay and every other section of `.auto/prompt.md` is left
  as it was written.
- **The plan is a file, not a switch.** `autoresearch_plan` writes `.auto/prompt.md`, `.auto/measure.sh` and
  `.auto/checks.sh` and never touches another file; a file already there is kept unless the agent says `replace`. A
  benchmark script is written executable, and nothing is run until the agent calls `autoresearch_experiment`.
- **A keep is a commit.** Git is checked before the benchmark runs: no repository, or no `user.name`/`user.email`
  to author the commit, is refused with what to set and nothing is run or logged. A `git add` or `git commit` that
  fails refuses the attempt too, so a keep is never logged with a commit that did not happen.
- **The baseline is the first attempt, and it is measured more than once.** The plan and the tool instructions say the
  first run changes no code, so later deltas are measured against the code as it was; and the baseline benchmark is
  run again until the primary metric has three samples, whose median is the baseline. A benchmark that already prints
  its own repeats needs one round.
- **Noise is measured, and a noisy baseline cannot set the floor for good.** A metric printed more than once is the
  median of its samples (the last value no longer decides), its spread (min–max, samples) is kept with the run and
  named in the answer, and a single-metric gain inside that spread or inside the median spread of the segment's
  recent runs is discarded as noise. The baseline's own spread is left out of that estimate.
- **One folder per session thing.** A session thing holds the folder it measured: `autoresearch_session_start` reuses
  only the thing that works in the folder asked for, and makes a new one for another folder, so no session's log is
  re-pointed at a folder it did not measure.
- **The loop stops itself.** When a segment reaches `maxIterations`, the run answers the limit and the session's mode
  turns to `paused`; the next attempt is refused until the agent starts a new segment with
  `autoresearch_experiment_set`.
- **The page never edits git or `.auto/`.** It reads the projection and calls the session's own methods.

## How it differs from upstream pi-autoresearch

| Upstream | This plugin |
|---|---|
| A terminal-Pi extension (`ExtensionAPI`, TUI widget, `pi.exec`, `pi.appendEntry`) | Pi Roam facets: a session thing and its server, worker tools, and a page view |
| `/autoresearch …` terminal commands and keybindings | The session's dashboard actions (pause, resume, refresh, clear) and the agent tools; no `/autoresearch` command and no terminal shortcuts |
| `/autoresearch create` writes `.auto/` into the working directory of the terminal Pi | `autoresearch_session_start` makes the session thing, points it at the session's folder (or the `folder` the agent names) and turns the loop on; `autoresearch_plan` writes the playbook and the harness: the agent starts everything, and a person sets nothing up |
| Session-tree entries with `/tree`, `/fork`, `/resume` rewinds | The log is the single source of truth (`.auto/log.jsonl`); there is no session-tree rewind |
| The experiment loop continues itself until a limit | The agent runs each attempt itself; the limit (`maxIterations`) and pause/resume still stop it |
| Compaction cadence and pause-on-manual-compaction | Not ported: no automatic compaction of the conversation and no summary injection |
| `hooks/before.sh` and `hooks/after.sh` with steering | Not ported |
| `skills/autoresearch-create` | Its playbook and harness are `autoresearch_plan` and the tool namespace instructions: no skill file, and no `autoresearch/<goal>-<date>` branch is made for the agent |
| `skills/autoresearch-finalize`, `-hooks` | No skill files; `finalize.sh` branch grouping and the hooks are not ported |
| `/autoresearch export` HTTP dashboard and the fullscreen TUI dashboard | The session's page dashboard over the same projection; no export server |
| `restoreLastKeptCode` runs `git clean -fdq` | Kept off by default (see Limits) |

The behavioural target — `METRIC`/`TIMING` contracts, keep/discard/crash/checks_failed decisions, geo-mean and Pareto
selection, baseline and segment rules, confidence, tips, attempt refs and frontier branches — is ported and covered by
tests.

## Develop

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
npm run test:page
```

`npm run test:page` runs the dashboard in a page of a real browser: it needs Chrome or Chromium (`CHROMIUM_BIN` names
one it does not find by itself).

Tests: the ported engine tests (`test/pareto`, `projection`, `timing`, `tips`, `paths`, `loop`, `jsonl`), the verdict and
`METRIC` contract (`test/verdict`), an end-to-end attempt in a disposable git repository (`test/runner`), the session
server over real logs (`test/server`, `test/session-view`), the plan's text and its bound (`test/plan`), the agent's
own start of a session with its folder and its plan (`test/start`), and the dashboard page (`test/dashboard`).

`test/start` builds the plugin from a temporary copy of its source. Chord's build takes `@earendil-works/pi-roam` from
the plugin's own `node_modules` to copy the built-in contracts the worker facet imports
(`@earendil-works/pi-roam/v1/worker/harness`), and refuses a published build that sits inside the plugin's own
repository; a copy puts it outside, as it is in a running Pi, where the app's own package is used.

## Design

- [High-level design](docs/design.md)
- [UI mocks](mocks/index.html)
- [Upstream provenance and licence](engine/NOTICE.md)

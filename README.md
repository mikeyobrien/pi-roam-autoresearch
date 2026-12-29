# AutoResearch

A Pi Roam plugin that ports the [`pi-autoresearch`](https://github.com/davebcn87/pi-autoresearch) 2.4.0 engine into
Roam: one measured benchmark attempt at a time, an automatic keep/discard decision, a durable experiment log, git
commits and attempt refs, and a dashboard over the same projection the agent tools answer.

Upstream reviewed: `davebcn87/pi-autoresearch` 2.4.0, GitHub `main` at `da4de3e`. No terminal Pi installation is
needed and nothing is read from `~/.pi/agent`.

## What it does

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
cd /home/mobrienv/Projects/autoresearch
npm install --ignore-scripts
npm run check
npm test
npm run test:page
```

Install the folder source in a running Pi and roll it out (a deliberate step, not part of the build):

```sh
~/.local/bin/pi-roam plugin install /home/mobrienv/Projects/autoresearch --yes
~/.local/bin/pi-roam apply
```

Once it is applied, a session works like this:

1. A person makes an **AutoResearch session** thing (Settings → + New) and gives it the folder that holds `.auto/` and
   the git repository.
2. The agent calls `autoresearch_experiment_set` with the metric and objectives, then `autoresearch_experiment` once per
   attempt, and `autoresearch_status` to read where it stands.
3. The person follows the run from the session's dashboard and pauses, resumes or clears the loop.

`.auto/` keeps upstream's layout: `prompt.md`, `measure.sh`, `checks.sh`, `log.jsonl`, `config.json`, `hooks/`. The
plugin adds `.auto/logs/run-<n>.log`, the complete output of each attempt, which is never committed.

## Limits and safety

- **This device only.** The benchmark, git and the log live on This device; the server facet reads
  `<folder>/.auto/log.jsonl` from this machine. A session working on another machine is refused, as with the Omarchy
  notification plugin.
- **No `git clean`.** Upstream's revert runs `git clean -fdq` and can delete untracked files. This port saves the
  attempt ref and resets and checks out the code tree, but never deletes an untracked file. Pass `clean: true` to
  `restoreLastKeptCode` to get upstream's behaviour back.
- **Nothing runs on load.** No installation, upgrade, background loop, remote service or telemetry. An experiment runs
  only when the agent calls the tool, and only inside the folder the person set on the session thing.
- **Benchmark output is untrusted data.** `METRIC` names are bounded and prototype keys are refused; values must be
  finite; a missing or zero required metric is reported as a format problem without logging or touching git.
- **Bounded answers.** Full output stays in `.auto/logs/`; the model and the page get the last 10 lines or 4 KB.
- **The page never edits git or `.auto/`.** It reads the projection and calls the session's own methods.

## How it differs from upstream pi-autoresearch

| Upstream | This plugin |
|---|---|
| A terminal-Pi extension (`ExtensionAPI`, TUI widget, `pi.exec`, `pi.appendEntry`) | Pi Roam facets: a session thing and its server, worker tools, and a page view |
| `/autoresearch …` terminal commands and keybindings | The session's dashboard actions (pause, resume, refresh, clear) and the agent tools; no `/autoresearch` command and no terminal shortcuts |
| Session-tree entries with `/tree`, `/fork`, `/resume` rewinds | The log is the single source of truth (`.auto/log.jsonl`); there is no session-tree rewind |
| The experiment loop continues itself until a limit | The agent runs each attempt itself; the limit (`maxIterations`) and pause/resume still stop it |
| Compaction cadence and pause-on-manual-compaction | Not ported: no automatic compaction of the conversation and no summary injection |
| `hooks/before.sh` and `hooks/after.sh` with steering | Not ported |
| `skills/autoresearch-create`, `-finalize`, `-hooks` | Their guidance is folded into the tool namespace instructions; no skill files, and `finalize.sh` branch grouping is not ported |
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
server over real logs (`test/server`, `test/session-view`), and the dashboard page (`test/dashboard`).

## Design

- [High-level design](docs/design.md)
- [UI mocks](mocks/index.html)
- [Upstream provenance and licence](engine/NOTICE.md)

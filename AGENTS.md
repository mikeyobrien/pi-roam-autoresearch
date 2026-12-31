# PI-ROAM-AUTORESEARCH

A Pi Roam plugin: the port of the `pi-autoresearch` 2.4.0 engine with native experiment controls. This repository is
the plugin itself — the repository root is the folder Pi Roam loads, and the manifest name `mobrienv.autoresearch`
matches `plugin()` in `plugin.ts`. The repository is `pi-roam-autoresearch`; the plugin id `mobrienv.autoresearch`
and the thing kind `mobrienv.autoresearch.session` are unchanged, so existing session things, the live install and the
dashboard keep working.

## Layout

- `plugin.ts`, `plugin.json` — the manifest and the plugin entry.
- `contract.ts` — the public contract: the `mobrienv.autoresearch.session` thing, its view, and the tool inputs and
  answers, `autoresearch_session_start`'s included.
- `server.ts`, `worker.ts`, `runner.ts`, `session-view.ts`, `plan.ts`, `web.tsx`, `messages.ts` — the server facet,
  the worker tools (the plan's prompt section among them), the attempt runner, the page view and their messages.
- `plan.ts` — the durable plan: upstream's playbook headings (`skills/autoresearch-create/SKILL.md`) composed from
  what the agent gives and the session's settings, and the bound on what reaches the agent's context.
- `engine/` — the vendored upstream modules with their MIT notice (`engine/NOTICE.md`, `engine/LICENSE`). Keep the
  provenance and do not edit upstream behaviour without a test that says why.
- `test/` — the ported engine tests, the verdict tests, the attempt runner, the server, and the dashboard page.
- `docs/design.md`, `mocks/` — the high-level design and its UI mocks.

## Node and tooling

- Use the bundled Node first on `PATH` (`v26.15.1`, the `engines.node` floor):
  `/home/mobrienv/.local/share/pi/install/pi-roam/202612251826/node/bin/node`. Add its directory to `PATH` in every
  shell you run npm or tests in.
- The `pi-roam` CLI is `~/.local/bin/pi-roam`; do not assume it is on `PATH`.
- `@earendil-works/pi-roam` stays a peer dependency and an exact dev dependency, never a runtime dependency. Do not add
  React, React DOM, Elanor, or other Pi Roam host packages. Plugins ship as source, not a `dist/` build, so use the
  `tsconfig.plugin.json` and `biome.plugin.json` bases the manifest package supplies.
- Keep `plugin.json`'s `version` equal to `package.json`'s `version`.

## Commands

```sh
npm install --ignore-scripts
npm run format
npm run check      # tsc -p . && biome check --error-on-warnings . && pi-roam plugin check .
npm test           # node --test over test/*.test.ts
npm run test:page  # node --test over test/*.test.tsx, in a real browser
```

Page tests need Chrome or Chromium; set `CHROMIUM_BIN` when automatic browser discovery fails. `npm run check` calls
`pi-roam plugin check .`, so put `~/.local/bin` on `PATH`.

`test/start` builds the plugin from a temporary copy of the source: Chord's build copies the app's own
`@earendil-works/pi-roam` files for a worker facet's `/v1/worker/harness` imports, and reads that package from the
plugin's `node_modules`, where `npm install` puts a published build inside this repository; Chord refuses it as
"outside the plugin's root". Copying the plugin out first makes the build see it as a running Pi does.

## Install and apply

Pi Roam watches a folder source; edits are pending until **Apply** on the Plugins page or `pi-roam apply`.
Dependency changes need a fresh `npm install --ignore-scripts` first.

```sh
~/.local/bin/pi-roam plugin install /home/mobrienv/Projects/pi-roam-autoresearch --yes
~/.local/bin/pi-roam apply
```

An install or apply in a running Pi is a deliberate step: do it only when the person has said so.

## Agent-driven setup

A person asks the agent to start AutoResearch; they never make the session thing, pick a folder or fill in a form.
`autoresearch_session_start` does all of it: it makes the thing in the agent's own session (or reuses the one there),
takes the folder the session works in unless the agent names another with `folder`, and turns the loop on. The kind's
`make` is open to agents (`make: { atLeast: editor }`), which it must stay for that to work. `autoresearch_plan` then
writes the plan (`.auto/prompt.md`) and, when the agent gives them, `.auto/measure.sh` and `.auto/checks.sh`; a file
already there is kept unless `replace` is true, and the plan is read back into the agent's context before every
request, so it is there at the start and after compaction. Keep any new step a person would otherwise do available as
a tool call, and keep the dashboard for following and steering a run, not for setting one up.

## Scope and safety

- This device only: the server facet reads `<folder>/.auto/log.jsonl` on this machine, and the worker runs
  `.auto/measure.sh`, `.auto/checks.sh` and git in the session's folder. The plan tool writes only inside that folder,
  through the same This-device check the attempt runner makes.
- A keep is a commit: the runner checks the repository and the git author identity before the benchmark runs, and a
  failed `git add`/`git commit` refuses the attempt instead of logging a keep. Never record a commit that did not
  happen.
- The first attempt changes no code: it is the baseline, and the baseline benchmark repeats until its primary metric
  has three samples whose median is the baseline. A metric printed more than once is the median of its samples; a gain
  inside that spread, or inside the median spread of the segment's recent runs (the baseline left out), is noise, not a
  keep. Reaching `maxIterations` pauses the session.
- Per-folder defaults live in `mobrienv.autoresearch.folder-defaults` things (keyed by folder, checked like a
  session's settings, folder on This device). A start reads them for omitted fields; explicit arguments win.
- One session thing holds one folder: `autoresearch_session_start` reuses only the thing working in the folder asked
  for and makes a new one otherwise, so a session's log is never re-pointed.
- Never `git clean`: a revert saves the attempt ref, resets and checks out, but deletes no untracked file.
- `.auto/log.jsonl` is the single source of truth; the page reads the projection and never edits git or `.auto/`.

## Git

Sign off each commit with the model and effort used. Keep build output, `node_modules/`, logs and `.auto/` artifacts out
of the repository.

## [Unreleased]

### Changed

- Starting AutoResearch no longer needs a filled-in form. The start's message to the chat is a canned prompt with
  blanks: what is known (the folder, the form, the folder's defaults) is filled in and the rest reads
  `[to fill in: …]`, asking the agent to interview the person — one or two targeted questions at a time, with a
  suggestion — before it writes the plan.
- `autoresearch_session_start` and the page's `start` no longer refuse a session without an objective or a metric:
  the session starts anyway, the answer names what is `missing` (name, metricName) and what to `ask`, and the agent
  asks the person for it, then calls `autoresearch_session_start` again with the answers.

### Added

- Per-folder AutoResearch defaults (`mobrienv.autoresearch.folder-defaults`): a thing keyed by a folder path that holds
  what a session in that folder would otherwise have to be told — objective, metric, unit, direction, objectives,
  selection strategy, regression floor, experiment limit, time goal and secondary metrics. People and agents make and
  edit one (`set`, checked as a session's settings are, with the folder checked on this device); agents have
  `autoresearch_defaults_set`, people have the defaults thing's own view.
- `autoresearch_session_start` and the Start form read the folder's defaults for the fields they leave out, so a start
  can be just `{}`; anything the call or the form gives still wins. The Start form fills itself in from the folder's
  defaults as soon as a folder is typed.

### Fixed

- The plan the agent reads no longer says "Nothing yet" after runs: the prompt section replaces the plan's "What's Been
  Tried" with what `.auto/log.jsonl` holds — each run's number, status, metric, description and, for a keep, its
  commit. The agent's own notes there stay, every other section of `.auto/prompt.md` is untouched, and the list is
  bounded (the newest 12 runs, 2000 characters, with a line saying how many older ones are left out).

### Added

- A person's explicit start from the session thing's page: a form for the folder on This device, the objective, the
  primary metric, its unit and direction, an optional experiment limit and optional secondary metrics. "Start research"
  configures the thing (same configure path and checks as the tools, plus a check that the folder is on this device)
  and puts a short message in the session's chat asking the agent to write the plan and the benchmark and run the
  attempts. The agent-driven `autoresearch_session_start` path stays as it is.
- `autoresearch_session_start` adopts a session thing of this session that has no folder yet (a thing a person made),
  so the thing the person is looking at becomes the session the agent works in; a thing holding another folder is
  never re-pointed.
- A session thing with no folder shows the start form instead of the default settings as if the session had a metric.

### Changed

- The repository is now `pi-roam-autoresearch` (folder `/home/mobrienv/Projects/pi-roam-autoresearch`, npm name
  `pi-roam-autoresearch`). The Pi Roam plugin id `mobrienv.autoresearch` and the thing kind
  `mobrienv.autoresearch.session` are unchanged, so existing session things, the live install and the dashboard keep
  working.

### Fixed

- The baseline's spread no longer poisons the segment: the noise floor is the run's own spread and the median of the
  segment's recent runs' spreads, the baseline left out, so one noisy baseline cannot set it for good; the discard
  reason names the floor and where it came from.
- A metric printed more than once is the median of its samples, not the last one: one slow round no longer decides a
  comparison. The answer and the run's asi say the value is a median and how many samples it came from. A single
  sample behaves exactly as before.
- The baseline is robust: the baseline benchmark is run again until the primary metric has three samples (a script
  that prints its own repeats needs one round), and their median is the baseline; the repeats are kept in the run's
  asi. The reported delta is therefore against what the code measured, not one round on a loaded machine.
- `autoresearch_session_start` no longer re-points a session thing at another folder: a session thing holds one
  folder, and another folder gets its own thing, so an earlier folder's log stays where it was.
- A keep whose commit failed is no longer logged as a keep. Git is checked before the benchmark runs: no repository, or
  no `user.name`/`user.email`, is refused with what to set and nothing runs or is logged; a failed `git add` or
  `git commit` refuses the attempt, so a run never claims a commit that did not happen.
- The baseline is now the first attempt on unchanged code: the plan template and the tool instructions say so, so a
  later gain is measured against the code as it was.
- Noise is measured and respected: repeated `METRIC` lines report their spread (min–max, samples), the spread is kept
  with the run, and a single-metric gain inside it (or inside the baseline's spread) is discarded as noise.
- The loop stops itself at `maxIterations`: the run answers the limit and the session's mode turns to `paused`, as
  upstream does, until the agent starts a new segment.
- `autoresearch_plan` can declare secondary metrics; they are named in the plan's Metrics section as tradeoff
  monitors.

### Added

- `autoresearch_plan`: the session's durable plan before the first experiment. It writes `.auto/prompt.md` with
  upstream's playbook headings (objective, metrics, how to run, files in scope, off limits, constraints, what's been
  tried) composed from what the agent gives and the session's settings, and writes `.auto/measure.sh` and
  `.auto/checks.sh` when the agent gives them, executable. Files that are already there are kept as they are unless
  `replace` is true.
- The plan is loaded into the agent's context before every request from `.auto/prompt.md`, so the agent has it at the
  start of a session and again after compaction; it is bounded to 16 KB and says what was left out.
- `autoresearch_session_start`: the agent starts AutoResearch itself. It makes this session's session thing (or reuses
  the one it already has), points it at the folder the session works in — or at `folder` when the agent names another
  on This device — sets the metric, objectives and limits, and turns the loop on. A person never makes the thing or
  picks a folder.
- The pi-autoresearch 2.4.0 engine ported into `engine/` with its MIT notice: paths, JSONL and segment
  reconstruction, the projection, Pareto and geo-mean selection, timing, coaching tips, the lifecycle state machine,
  and git attempt handling.
- `engine/metrics.ts`, `engine/confidence.ts` and `engine/verdict.ts`: the `METRIC` contract, the marginal confidence
  score and the keep/discard/crash/checks_failed verdict, extracted from upstream `index.ts`.
- The `mobrienv.autoresearch.session` thing with its server facet: settings, mode, and the read-only projection of
  `.auto/log.jsonl`, with pause, resume, clear, refresh and configure.
- The worker tools `autoresearch_experiment_set`, `autoresearch_experiment` and `autoresearch_status`, running
  `.auto/measure.sh`, `.auto/checks.sh` and git on This device.
- The session dashboard view with the projection, its actions, and a missing-log state.
- Tests: the ported engine tests, the verdict tests, an end-to-end attempt in a disposable git repository, the session
  server over real logs, and the dashboard page.
- The plugin was listed in the `roam-kit` monorepo's `workspaces` and `chord.plugins`; it now lives in its own repository, whose root is the plugin folder.

### Changed

- The `mobrienv.autoresearch.session` kind is now open to agents (`make: { atLeast: editor }`), so the session's agent
  can make one; the dashboard stays for following and steering a run.
- An attempt with no benchmark to run now names `autoresearch_plan` in its refusal.
- The README now documents install and usage, the limits, and every difference from upstream.
- The plugin moved out of the `roam-kit` monorepo into its own repository; the root `package.json` scripts (`check`,
  `test`, `test:page`) run the plugin checks directly instead of through a workspace.

### Decisions

- **Agent-driven setup:** the person only asks the agent to start AutoResearch. The agent makes the session thing, takes
  the session's own folder (or one it names) and configures the metric in one tool call, because it can do that through
  its tools; no manual thing creation, folder choice or form is required of a person.
- **The plan is the agent's, in a file:** upstream's create step wrote `.auto/prompt.md` and the harness from a skill.
  Here the agent does the same through `autoresearch_plan`, and the file is read back into its context every request,
  so the scope and constraints survive compaction. No human confirmation gate: upstream has none either.
- **Discovery:** the plugin is implemented and tested, so it is discovered by the monorepo's explicit lists; applying it
  in a running Pi stays a deliberate step.
- **Safety:** the port saves the attempt ref and reverts the code tree without `git clean`, so an experiment never
  deletes untracked user files. Upstream's clean is available as an option.
- **Scope:** the port runs on This device only and keeps `.auto/` as the source of truth. Session-tree rewinds,
  compaction, hooks, terminal commands and shortcuts, and the finalize branch-grouping script are documented gaps.

## [0.1.0]

### Added

- Design-only plugin scaffold, high-level design, and interactive UI mocks.

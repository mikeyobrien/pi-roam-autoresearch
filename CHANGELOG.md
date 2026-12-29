## [Unreleased]

### Added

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
- The README now documents install and usage, the limits, and every difference from upstream.
- The plugin moved out of the `roam-kit` monorepo into its own repository; the root `package.json` scripts (`check`,
  `test`, `test:page`) run the plugin checks directly instead of through a workspace.

### Decisions

- **Agent-driven setup:** the person only asks the agent to start AutoResearch. The agent makes the session thing, takes
  the session's own folder (or one it names) and configures the metric in one tool call, because it can do that through
  its tools; no manual thing creation, folder choice or form is required of a person.
- **Discovery:** the plugin is implemented and tested, so it is discovered by the monorepo's explicit lists; applying it
  in a running Pi stays a deliberate step.
- **Safety:** the port saves the attempt ref and reverts the code tree without `git clean`, so an experiment never
  deletes untracked user files. Upstream's clean is available as an option.
- **Scope:** the port runs on This device only and keeps `.auto/` as the source of truth. Session-tree rewinds,
  compaction, hooks, terminal commands and shortcuts, and the finalize branch-grouping script are documented gaps.

## [0.1.0]

### Added

- Design-only plugin scaffold, high-level design, and interactive UI mocks.

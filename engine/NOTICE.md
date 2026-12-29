# Upstream provenance

The modules in this folder are ported from [`davebcn87/pi-autoresearch`](https://github.com/davebcn87/pi-autoresearch)
2.4.0 (GitHub `main` at `da4de3e3b1d68b5421494e521f681bfb6d83cee4`), which is MIT licensed (see `LICENSE` beside
this file, Copyright (c) 2026 Tobi Lutke, David Cortés).

| File | Upstream source | Change |
|---|---|---|
| `paths.ts` | `extensions/pi-autoresearch/paths.ts` | unchanged |
| `jsonl.ts` | `extensions/pi-autoresearch/jsonl.ts` | dead helper `directionFrom` removed |
| `timing.ts` | `extensions/pi-autoresearch/timing.ts` | unchanged |
| `pareto.ts` | `extensions/pi-autoresearch/pareto.ts` | unchanged |
| `projection.ts` | `extensions/pi-autoresearch/projection.ts` | unchanged |
| `tips.ts` | `extensions/pi-autoresearch/tips.ts` | unchanged |
| `loop.ts` | `extensions/pi-autoresearch/loop.ts` | unchanged |
| `attempts.ts` | `extensions/pi-autoresearch/attempts.ts` | one added option: `clean` (default off), see below |
| `metrics.ts` | `extensions/pi-autoresearch/index.ts` | extracted: `METRIC` parsing, output tail truncation, number formatting |
| `confidence.ts` | `extensions/pi-autoresearch/index.ts` | extracted: marginal confidence score, baseline/best lookup |
| `verdict.ts` | `extensions/pi-autoresearch/index.ts` | extracted: keep/discard/crash/checks_failed decision and ASI assembly |

The terminal-Pi host integration in upstream `index.ts` (ExtensionAPI, TUI widgets, terminal commands, session-tree
entries) is not vendored; this plugin's `worker.ts`, `server.ts` and `web.tsx` replace it with Pi Roam's worker,
thing, and page APIs.

## Deliberate deviation: no `git clean`

Upstream `restoreLastKeptCode` runs `git reset`, `git checkout` and `git clean -fdq` (excluding `.auto` and the legacy
`autoresearch.*` files), so a non-kept run can delete untracked user files. `attempts.ts` here keeps the attempt ref
and the reset/checkout, and makes the clean opt-in through the `clean` option; Pi Roam's worker leaves it off.

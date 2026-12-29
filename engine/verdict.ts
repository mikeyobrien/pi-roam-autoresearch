// Extracted from upstream `index.ts`: how one experiment run's output becomes a keep/discard/crash/checks_failed
// verdict, its metric, its ASI, and the frontier branches a Pareto keep maintains. Pure: no process, no file, no Pi.
// Upstream provenance and license: see `engine/NOTICE.md`.
import { currentResults, findBestMetric, isBetter, sortedMedian } from "./confidence.ts";
import { firstSuccessfulRun, type ReconstructedRun } from "./jsonl.ts";
import { formatNum, parseMetricSamples, type Spread, spreadOf, spreadWidth } from "./metrics.ts";
import {
	buildParetoCandidates,
	classifyCandidate,
	classifyGeoMeanCandidate,
	computeParetoFrontier,
	frontierBranchName,
	type ObjectiveDef,
} from "./pareto.ts";

/** What a run is recorded as. */
export type RunStatus = "keep" | "discard" | "crash" | "checks_failed";

/** The session settings and history the verdict reads. */
export interface VerdictSession {
	results: readonly ReconstructedRun[];
	currentSegment: number;
	metricName: string;
	metricUnit: string;
	bestDirection: "lower" | "higher";
	objectives: readonly ObjectiveDef[];
	selectionStrategy?: "geomean" | "pareto";
	maxRegressionPercent?: number | null;
}

/** The optional experiment inputs the model may give. */
export interface ExperimentParams {
	description: string;
	hypothesis?: string;
	revisits_run?: number;
	asi?: Record<string, unknown>;
	keep_on_tie?: boolean;
}

/** What the benchmark and checks did, as the runner saw it. */
export interface ExperimentOutcome {
	output: string;
	benchmarkPassed: boolean;
	exitCode: number | null;
	timedOut: boolean;
	checksPass: boolean | null;
	checksTimedOut: boolean;
	checksDuration: number;
	durationSeconds: number;
	/** Every value each metric was printed with, when the benchmark printed some more than once. */
	samples?: ReadonlyMap<string, readonly number[]>;
}

/** The spread a run recorded in its `asi`, when it recorded one: how far its own samples reached. */
function recordedSpread(asi: Record<string, unknown> | undefined): Spread | undefined {
	const value = asi?.spread;
	if (typeof value !== "object" || value === null) return undefined;
	const { min, max, samples } = value as { min?: unknown; max?: unknown; samples?: unknown };
	if (typeof min !== "number" || typeof max !== "number" || typeof samples !== "number") return undefined;
	if (!Number.isFinite(min) || !Number.isFinite(max)) return undefined;
	return { min, max, samples };
}

/** The METRIC lines of one run's output, split into the primary and the tracked secondary metrics. */
export interface ParsedMetrics {
	/** The primary metric, or null when the output had no line for it. */
	primary: number | null;
	/** Every metric other than the primary. */
	secondary: Record<string, number>;
	/** Every metric found, in output order, or null when there were none. */
	all: Record<string, number> | null;
}

/**
 * Reads the `METRIC` lines of untrusted command output: a metric's value is the median of the samples it printed, so
 * one slow round cannot decide a comparison. A metric printed once is that one value, as before.
 */
export function parseExperimentMetrics(output: string, metricName: string): ParsedMetrics {
	const samples = parseMetricSamples(output);
	const map = new Map<string, number>();
	for (const [name, values] of samples) map.set(name, sortedMedian(values));
	const primary = map.get(metricName) ?? null;
	const secondary: Record<string, number> = {};
	for (const [name, value] of map) {
		if (name !== metricName) secondary[name] = value;
	}
	return { primary, secondary, all: map.size > 0 ? Object.fromEntries(map) : null };
}

/** How many of the segment's recent runs the noise floor reads, so one noisy baseline cannot set it for good. */
const RECENT_NOISE_RUNS = 5;

/**
 * The noise floor a run must beat to be kept: how far the run's own samples spread, and how far the segment's recent
 * runs spread (the median of their recorded widths, the baseline left out so one noisy baseline cannot set a floor for
 * the whole segment). 0 when neither is known.
 */
export function noiseFloor(
	session: VerdictSession,
	samples: ReadonlyMap<string, readonly number[]> | undefined,
): { floor: number; recent: number } {
	const own = spreadWidth(spreadOf(samples?.get(session.metricName)));
	const baseline = firstSuccessfulRun(session.results, session.currentSegment);
	const widths = currentResults(session.results, session.currentSegment)
		.filter((run) => run.run !== baseline?.run)
		.map((run) => spreadWidth(recordedSpread(run.asi)))
		.filter((width) => width > 0)
		.slice(-RECENT_NOISE_RUNS);
	const recent = widths.length === 0 ? 0 : sortedMedian(widths);
	return { floor: Math.max(own, recent), recent };
}

/**
 * Why a passing benchmark's output cannot be logged, or null when it can. A passing run that emitted no line for a
 * required objective, or a higher-is-better objective of 0, is a benchmark-format problem, not a result: nothing is
 * logged and git is left alone.
 */
export function requiredMetricProblem(session: VerdictSession, parsed: ParsedMetrics): string | null {
	const multiObjective = session.objectives.length >= 2;
	const missing = multiObjective
		? session.objectives.filter((o) => !(o.name in (parsed.all ?? {}))).map((o) => o.name)
		: parsed.primary === null
			? [session.metricName]
			: [];
	const invalidHigher =
		multiObjective && missing.length === 0
			? session.objectives
					.filter((o) => o.direction === "higher" && (parsed.all?.[o.name] ?? 0) <= 0)
					.map((o) => `${o.name}=${parsed.all?.[o.name]}`)
			: [];
	if (missing.length === 0 && invalidHigher.length === 0) return null;
	const found = parsed.all === null ? [] : Object.keys(parsed.all);
	const missingText = `did not emit required METRIC line(s): ${missing.map((name) => `"METRIC ${name}=<number>"`).join(", ")}`;
	const invalidText = `higher-is-better objective(s) must be > 0 (got ${invalidHigher.join(", ")})`;
	let text =
		missing.length > 0
			? `Incompatible benchmark output — ${missingText}.`
			: `Invalid benchmark output — ${invalidText}.`;
	if (found.length > 0) text += ` Found METRIC keys: ${found.join(", ")}.`;
	return text;
}

/** The verdict of one run. */
export interface Verdict {
	status: RunStatus;
	metric: number;
	secondary: Record<string, number>;
	asi?: Record<string, unknown>;
	/** Why the run was not kept, when it was not. */
	discardReason?: string;
	/** A one-line summary of a multi-objective score, when one was computed. */
	note?: string;
	/** Frontier runs this keep dominated, in Pareto mode. */
	dominatedRuns: number[];
	/** Frontier runs that dominated this discard, in Pareto mode. */
	dominatedBy: number[];
	/** The frontier branch a Pareto keep creates, when one is. */
	frontierBranch?: string;
}

function percent(part: number, whole: number): string {
	return (((part - whole) / Math.abs(whole)) * 100).toFixed(1);
}

/**
 * Decides the status of one run exactly as upstream does: crash on a failed benchmark, checks_failed on failed
 * checks, then keep or discard by the weighted geo-mean knee, the Pareto frontier, or the single primary metric.
 */
export function decideExperiment(
	outcome: ExperimentOutcome,
	session: VerdictSession,
	params: ExperimentParams,
): Verdict {
	const parsed = parseExperimentMetrics(outcome.output, session.metricName);
	const multiObjective = session.objectives.length >= 2;
	const paretoMode = multiObjective && session.selectionStrategy === "pareto";
	const prevBest = findBestMetric(session.results, session.currentSegment, session.bestDirection);

	let status: RunStatus;
	let metric: number;
	let discardReason = "";
	let note = "";
	let dominatedRuns: number[] = [];
	let dominatedBy: number[] = [];

	if (!outcome.benchmarkPassed) {
		status = "crash";
		metric = 0;
	} else if (outcome.checksPass === false) {
		status = "checks_failed";
		metric = parsed.primary ?? 0;
	} else if (multiObjective && session.selectionStrategy === "geomean") {
		metric = parsed.primary ?? 0;
		const existingKept = buildParetoCandidates(session.results, session.currentSegment, session.metricName);
		const candidateValues: Record<string, number> = { [session.metricName]: metric, ...parsed.secondary };
		const verdict = classifyGeoMeanCandidate(
			candidateValues,
			existingKept,
			session.objectives,
			session.maxRegressionPercent,
			params.keep_on_tie === true,
		);
		status = verdict.status;
		if (verdict.score) {
			const perObjective = session.objectives
				.map((o) => {
					const raw = verdict.score?.perObjectiveRawPct[o.name] ?? 0;
					return `${o.name} ${raw >= 0 ? "+" : ""}${raw.toFixed(1)}%`;
				})
				.join(", ");
			const delta = verdict.score.deltaPct;
			note = `Knee (geomean): ${delta >= 0 ? "+" : ""}${delta.toFixed(1)}% vs baseline (${perObjective})`;
		}
		if (verdict.status === "discard") discardReason = verdict.reason;
	} else if (paretoMode) {
		metric = parsed.primary ?? 0;
		const prevFrontier = computeParetoFrontier(
			buildParetoCandidates(session.results, session.currentSegment, session.metricName),
			session.objectives,
		).frontier;
		const candidateValues: Record<string, number> = { [session.metricName]: metric, ...parsed.secondary };
		const verdict = classifyCandidate(candidateValues, prevFrontier, session.objectives, params.keep_on_tie === true);
		if (verdict.status === "keep") {
			status = "keep";
			dominatedRuns = verdict.dominatedRuns;
		} else {
			status = "discard";
			dominatedBy = verdict.dominatedBy;
			discardReason = verdict.reason;
		}
	} else {
		metric = parsed.primary ?? 0;
		// A benchmark that prints the same metric more than once says how far its own measurement moves; a gain
		// inside that spread is noise, not an improvement. The floor is this run's spread and the median of the
		// segment's recent spreads (the baseline left out): a noisy baseline cannot set it for the whole segment.
		const { floor, recent } = noiseFloor(session, outcome.samples);
		const improved = prevBest === null || isBetter(metric, prevBest, session.bestDirection);
		const beyondNoise = prevBest === null || floor === 0 || Math.abs(prevBest - metric) > floor;
		const keepTie = params.keep_on_tie === true && prevBest !== null && metric === prevBest;
		status = (improved && beyondNoise) || keepTie ? "keep" : "discard";
		if (status === "discard" && prevBest !== null) {
			if (metric === prevBest) {
				discardReason = `tied best ${session.metricName} (${formatNum(prevBest, session.metricUnit)}; pass keep_on_tie: true to keep)`;
			} else if (improved && !beyondNoise) {
				const source =
					recent > 0 && recent >= spreadWidth(spreadOf(outcome.samples?.get(session.metricName)))
						? "recent runs' median"
						: "this run's samples";
				discardReason = `${session.metricName} ${formatNum(metric, session.metricUnit)} is within the noise of best ${formatNum(prevBest, session.metricUnit)} (floor ${formatNum(floor, session.metricUnit)} from ${source}; a gain inside it is not a keep)`;
			} else {
				const pctNote = prevBest !== 0 ? ` (${metric > prevBest ? "+" : ""}${percent(metric, prevBest)}%)` : "";
				discardReason = `${session.metricName} ${formatNum(metric, session.metricUnit)} did not beat best ${formatNum(prevBest, session.metricUnit)}${pctNote}`;
			}
		}
	}

	const asi: Record<string, unknown> =
		params.asi && typeof params.asi === "object" && !Array.isArray(params.asi) ? { ...params.asi } : {};
	// The spread this run's own samples showed, kept with the run so later runs know the floor it set, and the fact
	// that the metric is the median of those samples.
	const primarySamples = outcome.samples?.get(session.metricName);
	const primarySpread = spreadOf(primarySamples);
	if (primarySpread !== undefined) {
		asi.spread = { min: primarySpread.min, max: primarySpread.max, samples: primarySpread.samples };
		asi.metric_stat = `median of ${primarySpread.samples} samples`;
	}
	if (typeof params.hypothesis === "string" && params.hypothesis.trim() && !asi.hypothesis)
		asi.hypothesis = params.hypothesis.trim();
	if (typeof params.revisits_run === "number" && Number.isInteger(params.revisits_run) && params.revisits_run > 0) {
		asi.revisits_run = params.revisits_run;
	}
	if (status === "crash" && !asi.rollback_reason) {
		asi.rollback_reason = outcome.timedOut
			? `benchmark timeout (${outcome.durationSeconds.toFixed(1)}s)`
			: `benchmark failed (exit ${outcome.exitCode})`;
	} else if (status === "checks_failed" && !asi.rollback_reason) {
		asi.rollback_reason = outcome.checksTimedOut
			? `checks timeout (${outcome.checksDuration.toFixed(1)}s)`
			: "checks.sh failed";
	} else if (status === "discard" && discardReason && !asi.discard_reason) {
		asi.discard_reason = discardReason;
	}

	let frontierBranch: string | undefined;
	if (paretoMode && status === "keep") {
		frontierBranch = frontierBranchName(session.results.length + 1);
		asi.frontier_branch = frontierBranch;
		if (dominatedRuns.length > 0) asi.dominated_runs = dominatedRuns;
	} else if (paretoMode && status === "discard" && dominatedBy.length > 0) {
		asi.dominated_by = dominatedBy;
	}

	return {
		status,
		metric,
		secondary: status === "crash" ? {} : parsed.secondary,
		...(Object.keys(asi).length > 0 ? { asi } : {}),
		...(discardReason ? { discardReason } : {}),
		...(note ? { note } : {}),
		dominatedRuns,
		dominatedBy,
		...(frontierBranch ? { frontierBranch } : {}),
	};
}

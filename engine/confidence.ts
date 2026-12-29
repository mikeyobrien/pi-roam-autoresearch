// Extracted from upstream `index.ts`: the marginal confidence score and the baseline/best lookups over the log.
// Upstream provenance and license: see `engine/NOTICE.md`.
import { firstSuccessfulRun, type ReconstructedRun } from "./jsonl.ts";

/** Whether `current` is a better primary metric than `best` in this direction. */
export function isBetter(current: number, best: number, direction: "lower" | "higher"): boolean {
	return direction === "lower" ? current < best : current > best;
}

/** Runs of one segment. */
export function currentResults(results: readonly ReconstructedRun[], segment: number): ReconstructedRun[] {
	return results.filter((run) => run.segment === segment);
}

/** The median of a numeric list; 0 when empty. */
export function sortedMedian(values: readonly number[]): number {
	if (values.length === 0) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/** Baseline = the first successful (kept) measurement of the segment. */
export function findBaselineMetric(results: readonly ReconstructedRun[], segment: number): number | null {
	return firstSuccessfulRun(results, segment)?.metric ?? null;
}

/** Best = the optimal kept metric of the segment in the session's direction. */
export function findBestMetric(
	results: readonly ReconstructedRun[],
	segment: number,
	direction: "lower" | "higher",
): number | null {
	const kept = currentResults(results, segment)
		.filter((run) => !run.ignored && run.status === "keep")
		.map((run) => run.metric);
	if (kept.length === 0) return null;
	return direction === "lower" ? Math.min(...kept) : Math.max(...kept);
}

/**
 * The confidence score of the latest kept improvement against the local noise floor: the marginal gain of the best
 * kept metric over the previous best kept metric (baseline when there is only one improvement), divided by
 * min(MAD of the segment's values, median adjacent step). Null below three data points or with no noise.
 */
export function computeConfidence(
	results: readonly ReconstructedRun[],
	segment: number,
	direction: "lower" | "higher",
): number | null {
	const cur = currentResults(results, segment).filter(
		(run) => (run.status === "keep" || run.status === "discard") && run.metric > 0,
	);
	if (cur.length < 3) return null;

	const values = cur.map((run) => run.metric);
	const median = sortedMedian(values);
	const mad = sortedMedian(values.map((value) => Math.abs(value - median)));

	const stepDeltas: number[] = [];
	for (let i = 1; i < values.length; i++) {
		const delta = Math.abs(values[i] - values[i - 1]);
		if (delta > 0) stepDeltas.push(delta);
	}
	const stepMedian = stepDeltas.length > 0 ? sortedMedian(stepDeltas) : 0;
	const noiseFloor = mad > 0 && stepMedian > 0 ? Math.min(mad, stepMedian) : mad || stepMedian;
	if (noiseFloor === 0) return null;

	const baseline = findBaselineMetric(results, segment);
	if (baseline === null) return null;

	let bestKept: number | null = null;
	let prevBestKept: number | null = null;
	for (const run of cur) {
		if (run.status === "keep" && run.metric > 0) {
			if (bestKept === null) bestKept = run.metric;
			else if (isBetter(run.metric, bestKept, direction)) {
				prevBestKept = bestKept;
				bestKept = run.metric;
			}
		}
	}
	if (bestKept === null || bestKept === baseline) return null;

	const reference = prevBestKept ?? baseline;
	return Math.abs(bestKept - reference) / noiseFloor;
}

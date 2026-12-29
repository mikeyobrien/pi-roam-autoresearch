// The keep/discard/crash/checks_failed verdict and the METRIC output contract, as upstream decides them.
import assert from "node:assert/strict";
import test from "node:test";
import type { ReconstructedRun } from "../engine/jsonl.ts";
import { parseMetricLines, parseMetricSamples, spreadOf, truncateTail } from "../engine/metrics.ts";
import {
	decideExperiment,
	parseExperimentMetrics,
	requiredMetricProblem,
	type VerdictSession,
} from "../engine/verdict.ts";

function session(over: Partial<VerdictSession> = {}): VerdictSession {
	return {
		results: [],
		currentSegment: 0,
		metricName: "total_ms",
		metricUnit: "ms",
		bestDirection: "lower",
		objectives: [],
		selectionStrategy: "geomean",
		maxRegressionPercent: null,
		...over,
	};
}

function run(metric: number, status: ReconstructedRun["status"] = "keep"): ReconstructedRun {
	return {
		run: 1,
		commit: "abc1234",
		metric,
		metrics: {},
		status,
		description: "a run",
		timestamp: 1,
		segment: 0,
		confidence: null,
	};
}

const passed = {
	output: "METRIC total_ms=10\n",
	benchmarkPassed: true,
	exitCode: 0,
	timedOut: false,
	checksPass: null,
	checksTimedOut: false,
	checksDuration: 0,
	durationSeconds: 1,
};

test("the first passing measurement is the baseline and is kept", () => {
	const verdict = decideExperiment(passed, session(), { description: "baseline" });
	assert.equal(verdict.status, "keep");
	assert.equal(verdict.metric, 10);
	assert.equal(verdict.asi, undefined);
});

test("a worse measurement is discarded with the reason upstream gives", () => {
	const verdict = decideExperiment({ ...passed, output: "METRIC total_ms=12\n" }, session({ results: [run(10)] }), {
		description: "slower",
	});
	assert.equal(verdict.status, "discard");
	assert.match(verdict.discardReason ?? "", /total_ms 12ms did not beat best 10ms \(\+20\.0%\)/);
	assert.equal(verdict.asi?.discard_reason, verdict.discardReason);
});

test("a tie is discarded unless keep_on_tie is set", () => {
	const tied = decideExperiment(passed, session({ results: [run(10)] }), { description: "tie" });
	assert.equal(tied.status, "discard");
	assert.match(tied.discardReason ?? "", /tied best total_ms/);
	const kept = decideExperiment(passed, session({ results: [run(10)] }), {
		description: "tie",
		keep_on_tie: true,
	});
	assert.equal(kept.status, "keep");
});

test("a failed benchmark is a crash with the rollback reason and no metric", () => {
	const verdict = decideExperiment({ ...passed, benchmarkPassed: false, exitCode: 2, output: "boom\n" }, session(), {
		description: "broke it",
	});
	assert.equal(verdict.status, "crash");
	assert.equal(verdict.metric, 0);
	assert.equal(verdict.asi?.rollback_reason, "benchmark failed (exit 2)");
});

test("failed checks are checks_failed, keeping the parsed primary metric", () => {
	const verdict = decideExperiment({ ...passed, checksPass: false, checksDuration: 2 }, session(), {
		description: "checks",
	});
	assert.equal(verdict.status, "checks_failed");
	assert.equal(verdict.metric, 10);
	assert.equal(verdict.asi?.rollback_reason, "checks.sh failed");
});

test("multi-objective geomean keeps a balanced gain and discards a cliff", () => {
	const objectives = [
		{ name: "c1_tps", unit: "tok/s", direction: "higher" as const },
		{ name: "ttft_ms", unit: "ms", direction: "lower" as const },
	];
	const kept = session({
		metricName: "c1_tps",
		metricUnit: "tok/s",
		bestDirection: "higher",
		objectives,
		selectionStrategy: "geomean",
		results: [{ ...run(100), metrics: { ttft_ms: 100 } }],
	});
	const better = decideExperiment({ ...passed, output: "METRIC c1_tps=120\nMETRIC ttft_ms=95\n" }, kept, {
		description: "balanced",
	});
	assert.equal(better.status, "keep");
	assert.match(better.note ?? "", /Knee \(geomean\)/);
	const cliff = decideExperiment({ ...passed, output: "METRIC c1_tps=101\nMETRIC ttft_ms=200\n" }, kept, {
		description: "cliff",
	});
	assert.equal(cliff.status, "discard");
	assert.match(cliff.discardReason ?? "", /did not beat best|below effective min_delta_percent/);
});

test("pareto mode keeps a non-dominated specialist and names its frontier branch", () => {
	const objectives = [
		{ name: "c1_tps", unit: "tok/s", direction: "higher" as const },
		{ name: "ttft_ms", unit: "ms", direction: "lower" as const },
	];
	const pareto = session({
		metricName: "c1_tps",
		metricUnit: "tok/s",
		bestDirection: "higher",
		objectives,
		selectionStrategy: "pareto",
		results: [{ ...run(100), metrics: { ttft_ms: 100 } }],
	});
	const verdict = decideExperiment({ ...passed, output: "METRIC c1_tps=90\nMETRIC ttft_ms=50\n" }, pareto, {
		description: "specialist",
	});
	assert.equal(verdict.status, "keep");
	assert.equal(verdict.frontierBranch, "autoresearch/frontier/run-2");
	assert.deepEqual(verdict.dominatedRuns, []);
	const dominated = decideExperiment({ ...passed, output: "METRIC c1_tps=90\nMETRIC ttft_ms=150\n" }, pareto, {
		description: "worse on both",
	});
	assert.equal(dominated.status, "discard");
	assert.deepEqual(dominated.dominatedBy, [1]);
});

test("the hypothesis, revisits_run and asi the model gave are kept with the run", () => {
	const verdict = decideExperiment(passed, session(), {
		description: "with notes",
		hypothesis: "fewer copies",
		revisits_run: 3,
		asi: { note: "kept" },
	});
	assert.equal(verdict.asi?.hypothesis, "fewer copies");
	assert.equal(verdict.asi?.revisits_run, 3);
	assert.equal(verdict.asi?.note, "kept");
});

test("a passing benchmark without the required METRIC line is a format problem, not a result", () => {
	const parsed = parseExperimentMetrics("nothing here\n", "total_ms");
	assert.equal(parsed.primary, null);
	const problem = requiredMetricProblem(session(), parsed);
	assert.match(problem ?? "", /Incompatible benchmark output/);
	assert.match(problem ?? "", /METRIC total_ms=<number>/);
	assert.equal(requiredMetricProblem(session(), parseExperimentMetrics("METRIC total_ms=4\n", "total_ms")), null);
});

test("a zero higher-is-better objective is refused as invalid output", () => {
	const objectives = [
		{ name: "c1_tps", direction: "higher" as const },
		{ name: "ttft_ms", direction: "lower" as const },
	];
	const parsed = parseExperimentMetrics("METRIC c1_tps=0\nMETRIC ttft_ms=10\n", "c1_tps");
	const problem = requiredMetricProblem(
		session({ metricName: "c1_tps", objectives, bestDirection: "higher" }),
		parsed,
	);
	assert.match(problem ?? "", /higher-is-better objective\(s\) must be > 0/);
});

test("METRIC lines are parsed as data: bounded names, finite values, prototype keys refused", () => {
	const metrics = parseMetricLines(
		[
			"METRIC total_ms=12.5",
			"METRIC total_ms=9",
			"METRIC __proto__=1",
			"METRIC bad=NaN",
			"METRIC name with space=1",
			"METRIC total_µs=1500",
		].join("\n"),
	);
	assert.equal(metrics.get("total_ms"), 9);
	assert.equal(metrics.get("total_µs"), 1500);
	assert.equal(metrics.has("__proto__"), false);
	assert.equal(metrics.has("bad"), false);
	assert.equal(metrics.size, 2);
});

/** A run's benchmark outcome with the samples its output printed. */
function outcomeOf(output: string) {
	return {
		output,
		benchmarkPassed: true,
		exitCode: 0,
		timedOut: false,
		checksPass: null,
		checksTimedOut: false,
		checksDuration: 0,
		durationSeconds: 1,
		samples: parseMetricSamples(output),
	};
}

test("a noisy baseline does not set the floor for the whole segment", () => {
	// The baseline was measured on a loaded machine (18.2ms spread); a later run's 1ms gain is kept, because no
	// recent run spread and the baseline's own spread is not the floor.
	const baseline: ReconstructedRun = {
		...run(60),
		asi: { spread: { min: 41.8, max: 60, samples: 3 } },
	};
	const verdict = decideExperiment(outcomeOf("METRIC total_ms=59"), session({ results: [baseline] }), {
		description: "a 1ms gain",
	});
	assert.equal(verdict.status, "keep");
});

test("the floor is the median spread of the segment's recent runs", () => {
	const results: ReconstructedRun[] = [
		{ ...run(60), run: 1, asi: { spread: { min: 41.8, max: 60, samples: 3 } } },
		{ ...run(58, "discard"), run: 2, asi: { spread: { min: 54, max: 57, samples: 3 } } },
		{ ...run(57, "discard"), run: 3, asi: { spread: { min: 53, max: 56, samples: 3 } } },
	];
	// Recent widths 3 and 3: median 3. A 1ms gain over the best 60 is inside it.
	const verdict = decideExperiment(outcomeOf("METRIC total_ms=59"), session({ results }), {
		description: "a 1ms gain",
	});
	assert.equal(verdict.status, "discard");
	assert.match(verdict.discardReason ?? "", /within the noise of best 60/);
	assert.match(verdict.discardReason ?? "", /floor 3ms from recent runs/);
	// A 10ms gain clears the floor and is kept.
	const kept = decideExperiment(outcomeOf("METRIC total_ms=50"), session({ results }), {
		description: "a 10ms gain",
	});
	assert.equal(kept.status, "keep");
});

test("a metric printed more than once is the median of its samples, and its spread is kept with the run", () => {
	const output = "METRIC total_ms=47.03\nMETRIC total_ms=50.67\nMETRIC total_ms=48.58";
	assert.equal(parseExperimentMetrics(output, "total_ms").primary, 48.58, "the median, not the last sample");
	assert.equal(parseExperimentMetrics("METRIC total_ms=12", "total_ms").primary, 12, "one sample is unchanged");
	const verdict = decideExperiment(outcomeOf(output), session({ results: [run(60)] }), { description: "median" });
	assert.equal(verdict.metric, 48.58);
	assert.equal(verdict.status, "keep");
	assert.deepEqual(verdict.asi?.spread, { min: 47.03, max: 50.67, samples: 3 });
	assert.equal(verdict.asi?.metric_stat, "median of 3 samples");
	assert.deepEqual(spreadOf([44, 47, 50]), { min: 44, max: 50, samples: 3 });
	assert.equal(spreadOf([44]), undefined);
});

test("output tails keep the last lines and bytes and say what was left out", () => {
	const tail = truncateTail("1\n2\n3\n4\n", { maxLines: 2, maxBytes: 100 });
	assert.equal(tail.content, "3\n4\n");
	assert.equal(tail.truncated, true);
	assert.equal(tail.linesLeftOut, 2);
});

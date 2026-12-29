// @ts-nocheck -- vendored upstream test source, ported with its imports rewritten only

import assert from "node:assert/strict";
import test from "node:test";

import {
	classifyCandidate,
	classifyGeoMeanCandidate,
	computeGeoMeanMinDeltaPercent,
	computeParetoFrontier,
	dominates,
	findCrossoverPair,
} from "../engine/pareto.ts";

const OBJECTIVES = [
	{ name: "c1_tps", unit: "tok/s", direction: "higher" as const },
	{ name: "c4_tps", unit: "tok/s", direction: "higher" as const },
	{ name: "ttft_ms", unit: "ms", direction: "lower" as const },
];

test("dominates handles mixed higher/lower objectives strictly", () => {
	assert.equal(
		dominates({ c1_tps: 450, c4_tps: 800, ttft_ms: 90 }, { c1_tps: 440, c4_tps: 800, ttft_ms: 90 }, OBJECTIVES),
		true,
	);
	// Better on c1_tps, worse on ttft_ms -> neither dominates
	assert.equal(
		dominates({ c1_tps: 460, c4_tps: 800, ttft_ms: 110 }, { c1_tps: 440, c4_tps: 800, ttft_ms: 90 }, OBJECTIVES),
		false,
	);
	// Exact tie does not strictly dominate
	assert.equal(
		dominates({ c1_tps: 440, c4_tps: 800, ttft_ms: 90 }, { c1_tps: 440, c4_tps: 800, ttft_ms: 90 }, OBJECTIVES),
		false,
	);
});

test("computeParetoFrontier retains complementary specialists, prunes dominated points, and finds crossover pair", () => {
	const runs = [
		{ run: 1, commit: "aaa1111", description: "baseline", values: { c1_tps: 400, c4_tps: 600, ttft_ms: 120 } },
		// Strictly improves everything -> replaces run 1
		{ run: 2, commit: "bbb2222", description: "fused norm", values: { c1_tps: 430, c4_tps: 650, ttft_ms: 110 } },
		// Specialist A: big c4_tps gain, slightly higher ttft_ms -> stays on frontier beside run 2
		{ run: 3, commit: "ccc3333", description: "batch 4 dspark", values: { c1_tps: 425, c4_tps: 820, ttft_ms: 115 } },
		// Dominated by run 3 on all objectives -> discarded
		{ run: 4, commit: "ddd4444", description: "worse batch", values: { c1_tps: 410, c4_tps: 780, ttft_ms: 125 } },
		// Specialist B: fastest ttft_ms and c1_tps, lower c4_tps -> dominates run 2, coexists with run 3!
		{ run: 5, commit: "eee5555", description: "tc prefill", values: { c1_tps: 445, c4_tps: 660, ttft_ms: 85 } },
	];

	const pf = computeParetoFrontier(runs, OBJECTIVES);
	assert.deepEqual(
		pf.frontier.map((p) => p.run),
		[3, 5],
	);
	assert.equal(pf.champions.c1_tps.run, 5);
	assert.equal(pf.champions.ttft_ms.run, 5);
	assert.equal(pf.champions.c4_tps.run, 3);

	const pair = findCrossoverPair(pf);
	assert.ok(pair);
	assert.deepEqual([pair.left.run, pair.right.run].sort(), [3, 5]);

	// A unified crossover candidate that beats both #3 and #5 dominates the whole frontier!
	const unified = classifyCandidate({ c1_tps: 450, c4_tps: 840, ttft_ms: 80 }, pf.frontier, OBJECTIVES);
	assert.deepEqual(unified, { status: "keep", dominatedRuns: [3, 5] });
});

test("computeGeoMeanMinDeltaPercent propagates per-objective noise margins in quadrature instead of taking Math.max", () => {
	// Single objective -> exact identity
	assert.ok(
		Math.abs(computeGeoMeanMinDeltaPercent([{ name: "a", direction: "higher", minDeltaPercent: 4 }]) - 4) < 1e-9,
	);

	// Real regression case: [4%, 3%, 6%] equal weights used to require 6% geomean (Math.max),
	// discarding verified +6.8% / +5.6% / +3.1% (+5.14% geomean) wins!
	const objs = [
		{ name: "single_decode_tps", direction: "higher", weight: 1, minDeltaPercent: 4 },
		{ name: "six_decode_tps", direction: "higher", weight: 1, minDeltaPercent: 3 },
		{ name: "cold_prefill_tps", direction: "higher", weight: 1, minDeltaPercent: 6 },
	];
	const eff = computeGeoMeanMinDeltaPercent(objs);
	assert.ok(eff > 2.5 && eff < 2.65, `expected ~2.57%, got ${eff}`);

	const base = {
		run: 1,
		commit: "aaa",
		description: "base",
		values: { single_decode_tps: 315.73, six_decode_tps: 639.79, cold_prefill_tps: 22206.67 },
	};

	// Pure noise spike on the noisiest metric alone (+6% cold_prefill_tps, others flat) is still rejected
	const noisyCold = classifyGeoMeanCandidate(
		{ single_decode_tps: 315.73, six_decode_tps: 639.79, cold_prefill_tps: 22206.67 * 1.06 },
		[base],
		objs,
	);
	assert.equal(noisyCold.status, "discard");
	assert.match(noisyCold.reason, /below effective min_delta_percent \(2\.57%\)/);

	// Verified decode win (+6.8% single, +5.6% six, +3.1% cold -> +5.14% geomean) is kept!
	const realWin = classifyGeoMeanCandidate(
		{ single_decode_tps: 337.35, six_decode_tps: 675.31, cold_prefill_tps: 22886.93 },
		[base],
		objs,
	);
	assert.equal(realWin.status, "keep");

	// Low-weight noisy objective does not hijack the threshold
	const weighted = [
		{ name: "main", direction: "higher", weight: 4, minDeltaPercent: 1 },
		{ name: "noisy", direction: "higher", weight: 1, minDeltaPercent: 10 },
	];
	const weightedEff = computeGeoMeanMinDeltaPercent(weighted);
	assert.ok(weightedEff > 2.0 && weightedEff < 2.2, `expected ~2.09%, got ${weightedEff}`);
});

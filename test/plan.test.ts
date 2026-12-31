// The session's durable plan: the playbook the agent writes before the first experiment, and the text it reads back
// from it. Pure: the composition, the bound on what reaches the context, and the refusal when no benchmark is there.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { it } from "node:test";
import type { SessionConfig } from "../contract.ts";
import {
	missingFields,
	PLACEHOLDER_BLANK,
	PROMPT_FILE,
	planPromptText,
	renderPlan,
	startPrompt,
	triedList,
	withTried,
} from "../plan.ts";
import { ExperimentRefused, type MachineRunner, runExperiment } from "../runner.ts";

const CONFIG: SessionConfig = {
	workDir: "/tmp/autoresearch-plan-test",
	name: "Sorting",
	metricName: "total_ms",
	metricUnit: "ms",
	direction: "lower",
	objectives: [],
	selectionStrategy: "geomean",
};

it("writes upstream's playbook headings from what the agent gives and the session's settings", () => {
	const text = renderPlan(CONFIG, {
		objective: "make the sort of ten thousand rows faster",
		filesInScope: ["src/sort.ts"],
		offLimits: ["README.md"],
		constraints: ["the unit tests must pass"],
		tried: "- a merge sort was slower",
	});
	assert.match(text, /^# Autoresearch: Sorting/);
	assert.match(text, /## Objective\nmake the sort of ten thousand rows faster/);
	assert.match(text, /## Metrics\n- \*\*total_ms\*\* \(ms\), lower is better/);
	assert.match(text, /## How to Run\n`\.\/\.auto\/measure\.sh`/);
	assert.match(text, /## Files in Scope\n- src\/sort\.ts/);
	assert.match(text, /## Off Limits\n- README\.md/);
	assert.match(text, /## Constraints\n- the unit tests must pass/);
	assert.match(text, /## What's Been Tried\n- a merge sort was slower/);
});

it("names every objective and the session's limits when it has them", () => {
	const text = renderPlan(
		{
			...CONFIG,
			objectives: [
				{ name: "throughput", unit: "req/s", direction: "higher", weight: 2 },
				{ name: "latency", unit: "ms", direction: "lower" },
			],
			selectionStrategy: "pareto",
			maxRegressionPercent: 5,
			maxIterations: 20,
		},
		{ objective: "faster", filesInScope: ["src/sort.ts"] },
	);
	assert.match(text, /- \*\*throughput\*\* \(req\/s\), higher is better, weight 2/);
	assert.match(text, /- \*\*latency\*\* \(ms\), lower is better/);
	assert.match(text, /Selection: pareto/);
	assert.match(text, /regress more than 5%/);
	assert.match(text, /stops itself after 20 experiments/);
});

it("names the secondary metrics it watches beside the primary one", () => {
	const text = renderPlan(CONFIG, {
		objective: "faster",
		filesInScope: ["src/sort.ts"],
		secondaryMetrics: [
			{ name: "gpu_ms", unit: "ms", direction: "lower" },
			{ name: "peak_mb", direction: "lower" },
		],
	});
	assert.match(text, /- \*\*Secondary\*\*: gpu_ms \(ms\) lower is better, peak_mb lower is better/);
	assert.match(text, /independent tradeoff monitors/);
});

it("says in the chat what to optimize, where, and what the agent is to do next", () => {
	const prompt = startPrompt(
		{
			...CONFIG,
			workDir: "/home/mobrienv/Projects/x",
			name: "Sorting",
			metricName: "view_ms",
			metricUnit: "ms",
			maxIterations: 8,
		},
		[{ name: "gpu_ms", unit: "ms", direction: "lower" }],
	);
	assert.match(prompt, /Start AutoResearch in \/home\/mobrienv\/Projects\/x\./);
	assert.match(prompt, /Objective: Sorting/);
	assert.match(prompt, /Metric: view_ms in ms, lower is better/);
	assert.match(prompt, /Limits: stop after 8 experiments in this segment/);
	assert.match(prompt, /Secondary metrics: gpu_ms \(ms\) \(lower is better\)/);
	assert.match(prompt, /autoresearch_plan/);
	assert.match(prompt, /autoresearch_experiment/);
});

it("replaces What's Been Tried with what the log says, keeping every other section", () => {
	const plan = renderPlan(CONFIG, { objective: "faster", filesInScope: ["src/sort.ts"], constraints: ["tests pass"] });
	const tried = triedList(
		[
			{ run: 1, status: "keep", metric: 164.1, description: "Baseline: no code change", commit: "abc1234" },
			{ run: 2, status: "discard", metric: 70.35, description: "a slower idea" },
		],
		"ms",
	);
	const shown = withTried(plan, tried);
	assert.equal(shown.includes("Nothing yet"), false, "the stale default is gone");
	assert.match(shown, /## What's Been Tried\n- #1 keep 164\.10ms \(abc1234\) — Baseline: no code change/);
	assert.match(shown, /- #2 discard 70\.35ms — a slower idea/);
	// Everything the agent authored is left exactly as it was.
	const before = plan.slice(0, plan.indexOf("## What's Been Tried"));
	assert.ok(
		shown.startsWith(before),
		"Objective, Metrics, How to Run, Files in Scope, Off Limits and Constraints are untouched",
	);
});

it("keeps the agent's own notes in What's Been Tried above the runs", () => {
	const plan = renderPlan(CONFIG, { objective: "faster", filesInScope: [], tried: "- a merge sort was slower" });
	const shown = withTried(plan, "- #1 keep 10ms (abc1234) — baseline");
	assert.match(shown, /## What's Been Tried\n- a merge sort was slower\n- #1 keep 10ms/);
});

it("bounds the tried list: the newest runs that fit, and a line saying how many are left out", () => {
	const runs = Array.from({ length: 20 }, (_, i) => ({
		run: i + 1,
		status: "discard",
		metric: 10 + i,
		description: `attempt ${i + 1}`,
	}));
	const tried = triedList(runs);
	const lines = tried.split("\n");
	assert.match(lines[0], /^- \(8 earlier runs not shown; read \.auto\/log\.jsonl for all of them\)$/);
	assert.equal(lines.length, 13, "twelve runs and the note");
	assert.match(tried, /#20 discard 29/);
	assert.equal(tried.includes("#8 "), false);
	assert.equal(triedList(runs), tried, "the same runs always give the same text");
});

it("leaves blanks in the canned prompt for what the person has not given", () => {
	const prompt = startPrompt(
		{ ...CONFIG, workDir: "/home/mobrienv/Projects/x", name: "AutoResearch", metricName: "metric", metricUnit: "" },
		undefined,
	);
	assert.match(prompt, /Start AutoResearch in \/home\/mobrienv\/Projects\/x\./);
	assert.match(prompt, /Objective: \[to fill in: what are we optimizing/);
	assert.match(prompt, /Metric: \[to fill in: the number the benchmark prints/);
	assert.match(prompt, /Limits: none given/);
	assert.match(prompt, /Secondary metrics: none given/);
	assert.match(prompt, /Ask me for what is still blank — one or two questions at a time, with a suggestion/);
	assert.equal(prompt.includes(PLACEHOLDER_BLANK.name), true);
	assert.deepEqual(missingFields({ ...CONFIG, name: "AutoResearch", metricName: "metric" }), ["name", "metricName"]);
	assert.deepEqual(missingFields({ ...CONFIG, name: "Sorting", metricName: "view_ms" }), []);
});

it("says the first attempt changes nothing, so it is the baseline", () => {
	const text = renderPlan(CONFIG, { objective: "faster", filesInScope: ["src/sort.ts"] });
	assert.match(text, /The first attempt must change nothing/);
	assert.match(text, /so it is the baseline every\s+later attempt is measured against/);
});

it("says so when the agent gave nothing for a part", () => {
	const text = renderPlan(CONFIG, { objective: "faster", filesInScope: [] });
	assert.match(text, /## Files in Scope\n- \(none given\)/);
	assert.match(text, /## What's Been Tried\n- Nothing yet\./);
});

it("puts the plan in the context within its bound, and says what was left out", () => {
	const short = planPromptText("/tmp/x", "# Autoresearch: Sorting\n");
	assert.match(short, /AutoResearch plan — \/tmp\/x\/\.auto\/prompt\.md/);
	assert.match(short, /# Autoresearch: Sorting/);
	assert.ok(!short.includes("more characters"));

	const long = planPromptText("/tmp/x", "a".repeat(100), 40);
	assert.match(long, /60 more characters; read the file for the rest/);
});

it("refuses an attempt with no benchmark to run, naming the plan tool", async () => {
	const dir = fs.mkdtempSync(path.join(tmpdir(), "autoresearch-nomeasure-"));
	try {
		const machine: MachineRunner = {
			exec: async () => ({ exitCode: 0, timedOut: false }),
			readText: async () => undefined,
			exists: async (file) => fs.existsSync(file),
			appendText: async () => {},
			writeText: async () => {},
			now: () => Date.now(),
		};
		await assert.rejects(
			runExperiment(machine, { ...CONFIG, workDir: dir }, "on", { description: "one attempt" }),
			(error: unknown) => error instanceof ExperimentRefused && /autoresearch_plan/.test(error.message),
		);
		assert.equal(PROMPT_FILE, ".auto/prompt.md");
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

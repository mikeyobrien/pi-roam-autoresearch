// The session's durable plan: the playbook the agent writes before the first experiment, and the text it reads back
// from it. Pure: the composition, the bound on what reaches the context, and the refusal when no benchmark is there.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { it } from "node:test";
import type { SessionConfig } from "../contract.ts";
import { PROMPT_FILE, planPromptText, renderPlan, startPrompt } from "../plan.ts";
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
	assert.match(
		prompt,
		/Start AutoResearch in \/home\/mobrienv\/Projects\/x — Sorting: measure view_ms in ms, lower is better/,
	);
	assert.match(prompt, /Stop after 8 experiments in this segment/);
	assert.match(prompt, /Also watch gpu_ms \(ms\) \(lower is better\)/);
	assert.match(prompt, /autoresearch_plan/);
	assert.match(prompt, /autoresearch_experiment/);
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

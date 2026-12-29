// The session's settings and its read-only projection, over real `.auto/log.jsonl` files on this machine: what the page
// draws and what the tools report, from the one projection the ported engine derives.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import type { SessionConfig } from "../contract.ts";
import {
	appendConfigEntry,
	clearLog,
	DEFAULT_CONFIG,
	emptyProjection,
	normalizeConfig,
	readProjection,
	startsNewBaseline,
} from "../session-view.ts";

let folder: string;

function config(over: Partial<SessionConfig> = {}): SessionConfig {
	return {
		...DEFAULT_CONFIG,
		workDir: folder,
		name: "Projection test",
		metricName: "total_ms",
		metricUnit: "ms",
		...over,
	};
}

function writeLog(lines: readonly string[]): void {
	fs.mkdirSync(path.join(folder, ".auto"), { recursive: true });
	fs.writeFileSync(path.join(folder, ".auto/log.jsonl"), `${lines.join("\n")}\n`);
}

const RUN = (run: number, metric: number, status: string, metrics: Record<string, number> = {}) =>
	JSON.stringify({
		run,
		commit: "abc1234",
		metric,
		metrics,
		status,
		description: `run ${run}`,
		timestamp: 1,
		segment: 0,
		confidence: null,
	});

beforeEach(() => {
	folder = fs.mkdtempSync(path.join(tmpdir(), "autoresearch-view-"));
});

afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

it("projects baseline, best and counts from the log", () => {
	writeLog([
		JSON.stringify({
			type: "config",
			name: "Projection test",
			metricName: "total_ms",
			metricUnit: "ms",
			bestDirection: "lower",
			selectionStrategy: "geomean",
		}),
		RUN(1, 10, "keep", { render_ms: 4 }),
		RUN(2, 12, "discard", { render_ms: 5 }),
		RUN(3, 7, "keep", { render_ms: 3 }),
	]);
	const projection = readProjection(config(), 1234);
	assert.equal(projection.ready, true);
	assert.equal(projection.name, "Projection test");
	assert.equal(projection.primaryName, "total_ms");
	assert.equal(projection.primaryUnit, "ms");
	assert.equal(projection.direction, "lower");
	assert.equal(projection.counts.total, 3);
	assert.equal(projection.counts.keep, 2);
	assert.equal(projection.counts.discard, 1);
	assert.equal(projection.baseline?.run, 1);
	assert.equal(projection.baseline?.metric, 10);
	assert.equal(projection.best?.run, 3);
	assert.equal(projection.best?.metric, 7);
	assert.equal(projection.best?.deltaPct, -30);
	assert.equal(projection.runs.length, 3);
	assert.equal(projection.updatedAt, 1234);
	assert.equal(projection.objectives, undefined, "one objective is not multi-objective mode");
});

it("summarises a multi-objective session at its knee run", () => {
	writeLog([
		JSON.stringify({
			type: "config",
			name: "Multi",
			metricName: "c1_tps",
			metricUnit: "tok/s",
			bestDirection: "higher",
			selectionStrategy: "geomean",
			objectives: [
				{ name: "c1_tps", unit: "tok/s", direction: "higher" },
				{ name: "ttft_ms", unit: "ms", direction: "lower" },
			],
		}),
		RUN(1, 100, "keep", { ttft_ms: 100 }),
		RUN(2, 120, "keep", { ttft_ms: 95 }),
	]);
	const projection = readProjection(config({ metricName: "c1_tps", direction: "higher" }));
	assert.equal(projection.ready, true);
	assert.equal(projection.objectives?.strategy, "geomean");
	assert.equal(projection.objectives?.kneeRun, 2);
	assert.equal(projection.objectives?.objectives.length, 2);
	assert.equal(projection.objectives?.objectives[0].name, "c1_tps");
});

it("reports a missing folder, a missing log and an unset folder as not ready", () => {
	assert.match(readProjection(config()).error ?? "", /does not exist yet/);
	assert.match(readProjection(config({ workDir: undefined })).error ?? "", /no folder is set/);
	assert.match(readProjection(config({ workDir: `${folder}/nowhere` })).error ?? "", /does not exist yet/);
	const empty = emptyProjection(DEFAULT_CONFIG, 7);
	assert.equal(empty.ready, false);
	assert.equal(empty.updatedAt, 7);
});

it("records settings as a config entry and starts a segment only when the experiment changes", () => {
	const first = normalizeConfig(DEFAULT_CONFIG, { workDir: folder, metricName: "total_ms", metricUnit: "ms" });
	assert.equal(startsNewBaseline(DEFAULT_CONFIG, first), true, "a new metric is a new experiment");
	appendConfigEntry(folder, first, true);
	appendConfigEntry(folder, normalizeConfig(first, { name: "renamed" }), false);
	const lines = fs
		.readFileSync(path.join(folder, ".auto/log.jsonl"), "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as Record<string, unknown>);
	assert.equal(lines[0].type, "config");
	assert.equal(lines[0].metricName, "total_ms");
	assert.equal(lines[0].resetBaseline, undefined);
	assert.equal(lines[1].resetBaseline, false);
	assert.equal(startsNewBaseline(first, normalizeConfig(first, { metricName: "other_ms" })), true);
	assert.equal(
		startsNewBaseline(
			first,
			normalizeConfig(first, {
				objectives: [
					{ name: "total_ms", direction: "lower" },
					{ name: "calls", direction: "lower" },
				],
			}),
		),
		true,
	);
});

it("clears only the log, and leaves a session with no folder alone", () => {
	writeLog([RUN(1, 10, "keep")]);
	fs.writeFileSync(path.join(folder, "code.txt"), "keep me\n");
	assert.equal(clearLog(config()), "paused");
	assert.equal(fs.readFileSync(path.join(folder, ".auto/log.jsonl"), "utf8"), "");
	assert.equal(fs.readFileSync(path.join(folder, "code.txt"), "utf8"), "keep me\n");
	assert.equal(clearLog(config({ workDir: undefined })), "paused");
});

it("refuses settings that would break the log's contract", () => {
	assert.throws(() => normalizeConfig(DEFAULT_CONFIG, { metricName: "" }), /metric name must not be empty/);
	assert.throws(
		() => normalizeConfig(DEFAULT_CONFIG, { objectives: [{ name: "total_ms", direction: "lower" }] }),
		/two or more objectives/,
	);
	assert.throws(
		() =>
			normalizeConfig(DEFAULT_CONFIG, {
				objectives: [
					{ name: "total_ms", direction: "lower" },
					{ name: "total_ms", direction: "higher" },
				],
			}),
		/is given twice/,
	);
	assert.throws(() => normalizeConfig(DEFAULT_CONFIG, { maxIterations: 0 }), /at least 1/);
});

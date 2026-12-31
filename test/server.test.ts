// The AutoResearch session thing on the server: settings turn the loop on, the projection follows .auto/log.jsonl,
// and pause, resume, clear and refresh behave as the page and the tools expect.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { AutoResearchDefaultsKind, AutoResearchSessionKind } from "../contract.ts";
import { autoresearchPlugin } from "../plugin.ts";
import sessionServer from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let k: KindServer<typeof AutoResearchSessionKind>;
let folder: string;

const CONFIG_HEADER = JSON.stringify({
	type: "config",
	name: "Unit test session",
	metricName: "total_ms",
	metricUnit: "ms",
	bestDirection: "lower",
	selectionStrategy: "geomean",
	maxRegressionPercent: null,
	maxIterations: null,
});

const RUN = (run: number, metric: number, status: string) =>
	JSON.stringify({
		run,
		commit: "abc1234",
		metric,
		metrics: {},
		status,
		description: `run ${run}`,
		timestamp: 1,
		segment: 0,
		confidence: null,
	});

function writeLog(lines: readonly string[]): void {
	fs.mkdirSync(path.join(folder, ".auto"), { recursive: true });
	fs.writeFileSync(path.join(folder, ".auto/log.jsonl"), `${lines.join("\n")}\n`);
}

beforeEach(async () => {
	folder = fs.mkdtempSync(path.join(tmpdir(), "autoresearch-server-"));
	k = await kindServer(
		{ name: autoresearchPlugin.name, root: ROOT, server: sessionServer },
		AutoResearchSessionKind,
		context,
	);
});

afterEach(() => {
	k.close();
	fs.rmSync(folder, { recursive: true, force: true });
});

it("reads the log into a projection a reader sees", async () => {
	writeLog([CONFIG_HEADER, RUN(1, 10, "keep"), RUN(2, 12, "discard")]);
	const ann = await k.person("Ann");
	const session = await k.thingIn(k.pi, "Research", { workDir: folder });
	await k.role(k.pi, session, { kind: "person", person: ann.person }, "viewer");
	await k.holding(ann, k.pi, session, async (ref, ctx) => {
		assert.equal(ref.pause, undefined, "a viewer cannot pause");
		const refresh = ref.refresh;
		assert.ok(refresh !== undefined, "a viewer may read");
		const projection = await refresh({}, ctx);
		assert.equal(projection.ready, true);
		assert.equal(projection.primaryName, "total_ms");
		assert.equal(projection.direction, "lower");
		assert.equal(projection.counts.total, 2);
		assert.equal(projection.counts.keep, 1);
		assert.equal(projection.counts.discard, 1);
		assert.equal(projection.baseline?.metric, 10);
		assert.equal(projection.runs.length, 2);
	});
});

it("reports a missing log as not ready, with the reason", async () => {
	const ann = await k.person("Ann");
	const session = await k.thingIn(k.pi, "Research", { workDir: folder });
	await k.role(k.pi, session, { kind: "person", person: ann.person }, "editor");
	await k.holding(ann, k.pi, session, async (ref, ctx) => {
		const refresh = ref.refresh;
		assert.ok(refresh !== undefined, "an editor may read");
		const projection = await refresh({}, ctx);
		assert.equal(projection.ready, false);
		assert.match(projection.error ?? "", /does not exist yet/);
		assert.deepEqual(projection.runs, []);
	});
});

it("setting the metric turns the loop on and records the settings in the log", async () => {
	writeLog([CONFIG_HEADER, RUN(1, 10, "keep")]);
	const ann = await k.person("Ann");
	const session = await k.thingIn(k.pi, "Research", { workDir: folder });
	await k.role(k.pi, session, { kind: "person", person: ann.person }, "editor");
	await k.holding(ann, k.pi, session, async (ref, ctx) => {
		await until(ref.mode!, (mode) => mode === "off", within("the initial mode", ctx));
		const config = await ref.configure!({ metricName: "total_ms", metricUnit: "ms", direction: "lower" }, ctx);
		assert.equal(config.metricName, "total_ms");
		await until(ref.mode!, (mode) => mode === "on", within("the mode after configure", ctx));
		const projection = await ref.refresh!({}, ctx);
		assert.equal(projection.ready, true);
		assert.equal(projection.primaryName, "total_ms");
		const lines = fs.readFileSync(path.join(folder, ".auto/log.jsonl"), "utf8").trim().split("\n");
		const last = JSON.parse(lines[lines.length - 1]) as Record<string, unknown>;
		assert.equal(last.type, "config");
		assert.equal(last.metricName, "total_ms");
		assert.equal(last.bestDirection, "lower");
		assert.equal(last.resetBaseline, undefined, "an unchanged metric does not start a new segment");
	});
});

it("pauses, resumes, and clears the log without touching anything else", async () => {
	writeLog([CONFIG_HEADER, RUN(1, 10, "keep")]);
	fs.writeFileSync(path.join(folder, "code.txt"), "keep me\n");
	const ann = await k.person("Ann");
	const session = await k.thingIn(k.pi, "Research", { workDir: folder });
	await k.role(k.pi, session, { kind: "person", person: ann.person }, "editor");
	await k.holding(ann, k.pi, session, async (ref, ctx) => {
		assert.equal(await ref.pause!({}, ctx), "paused");
		assert.equal(ref.mode?.value, "paused");
		assert.equal(await ref.resume!({}, ctx), "on");
		assert.equal(ref.mode?.value, "on");
		assert.equal(await ref.clear!({}, ctx), "paused");
		assert.equal(ref.mode?.value, "paused");
		assert.equal(fs.readFileSync(path.join(folder, ".auto/log.jsonl"), "utf8"), "");
		assert.equal(fs.readFileSync(path.join(folder, "code.txt"), "utf8"), "keep me\n");
		const projection = await ref.refresh!({}, ctx);
		assert.equal(projection.counts.total, 0);
	});
});

it("starts from the page's form: checks the folder, sets the session and answers the chat message", async () => {
	const ann = await k.person("Ann");
	const session = await k.thingIn(k.pi, "Research", {});
	await k.role(k.pi, session, { kind: "person", person: ann.person }, "editor");
	await k.holding(ann, k.pi, session, async (ref, ctx) => {
		await assert.rejects(
			() =>
				ref.start!({ workDir: "/tmp/autoresearch-not-a-folder-xyz", name: "Sorting", metricName: "total_ms" }, ctx),
			/is not a folder on this device/,
		);
		const answer = await ref.start!(
			{
				workDir: folder,
				name: "Sorting",
				metricName: "total_ms",
				metricUnit: "ms",
				maxIterations: 8,
				secondaryMetrics: [{ name: "gpu_ms", unit: "ms", direction: "lower" }],
			},
			ctx,
		);
		assert.equal(answer.config.workDir, folder);
		assert.equal(answer.config.name, "Sorting");
		assert.equal(answer.config.maxIterations, 8);
		assert.equal(ref.mode?.value, "on");
		assert.match(answer.prompt, new RegExp(`Start AutoResearch in ${folder}`));
		assert.match(answer.prompt, /Metric: total_ms in ms, lower is better/);
		assert.match(answer.prompt, /Limits: stop after 8 experiments in this segment/);
		assert.match(answer.prompt, /Secondary metrics: gpu_ms \(ms\) \(lower is better\)/);
		assert.match(answer.prompt, /autoresearch_plan/);
		const lines = fs.readFileSync(path.join(folder, ".auto/log.jsonl"), "utf8").trim().split("\n");
		const last = JSON.parse(lines[lines.length - 1]) as Record<string, unknown>;
		assert.equal(last.type, "config");
		assert.equal(last.metricName, "total_ms");
	});
});

it("refuses defaults for a folder that is not on this device and fields a session would refuse", async () => {
	const defaults = await kindServer(
		{ name: autoresearchPlugin.name, root: ROOT, server: sessionServer },
		AutoResearchDefaultsKind,
		context,
	);
	try {
		const ann = await defaults.person("Ann");
		const thing = await defaults.thingIn(defaults.pi, "Defaults", { folder });
		await defaults.role(defaults.pi, thing, { kind: "person", person: ann.person }, "editor");
		await defaults.holding(ann, defaults.pi, thing, async (ref, ctx) => {
			await assert.rejects(
				() => ref.set!({ folder: "/tmp/autoresearch-not-a-folder-xyz", name: "x" }, ctx),
				/is not a folder on this device/,
			);
			await assert.rejects(() => ref.set!({ folder, metricName: "not a metric" }, ctx), /expected to match/);
			const saved = await ref.set!(
				{ folder, name: "Saved", metricName: "view_ms", metricUnit: "ms", maxIterations: 4 },
				ctx,
			);
			assert.equal(saved.metricName, "view_ms");
			assert.equal(saved.maxIterations, 4);
			assert.equal(ref.defaults?.value.metricName, "view_ms");
		});
	} finally {
		defaults.close();
	}
});
it("refuses one objective and a relative folder", async () => {
	const ann = await k.person("Ann");
	const session = await k.thingIn(k.pi, "Research", { workDir: folder });
	await k.role(k.pi, session, { kind: "person", person: ann.person }, "editor");
	await k.holding(ann, k.pi, session, async (ref, ctx) => {
		await assert.rejects(
			() => ref.configure!({ objectives: [{ name: "total_ms", direction: "lower" }] }, ctx),
			/two or more objectives/,
		);
		await assert.rejects(() => ref.configure!({ workDir: "relative/folder" }, ctx), /expected to match/);
	});
});

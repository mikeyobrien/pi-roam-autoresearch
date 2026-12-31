// The agent starts AutoResearch by itself, as the person asks: autoresearch_session_start makes this session's
// AutoResearch session thing, points it at the session's own folder without a person picking one, turns the loop on, and
// reuses the thing it made when it is called again. The folder it writes is the one the session works in, unless the
// agent names another. autoresearch_plan then writes the plan and the harness the agent gives, keeps what is already
// there unless told to replace it, and the plan it wrote comes back in its context from .auto/prompt.md.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	builtInPlugin,
	ids,
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { AutoResearchSessionKind } from "../contract.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let t: TestServer;
let folder: string;
let plugin: string;

/**
 * A copy of this plugin in a temporary folder, for the worker facet to build from.
 *
 * Chord's build reads an import of `@earendil-works/pi-roam/v1/worker/harness` as a copy of the app's own file, and
 * takes the app's package from the plugin's `node_modules`: a published build sitting in the plugin's own repository is
 * refused as "outside the plugin's root" (the path is the plugin's `node_modules` before it is the app's published
 * file). Building the copy puts the app's package outside the plugin's folder, as it is in a running Pi.
 */
function copyPlugin(): string {
	const into = fs.mkdtempSync(path.join(tmpdir(), "autoresearch-plugin-"));
	for (const entry of fs.readdirSync(ROOT, { withFileTypes: true })) {
		if (entry.name === "node_modules" || entry.name === ".git") continue;
		fs.cpSync(path.join(ROOT, entry.name), path.join(into, entry.name), { recursive: true });
	}
	return into;
}

/** Runs git in the test's own folder, for the cases that need a repository. */
function git(cwd: string, ...args: string[]): string {
	const result = spawnSync("git", args, { cwd, encoding: "utf8" });
	assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stdout}${result.stderr}`);
	return (result.stdout ?? "").trim();
}

/** The text of the latest tool result the model got. */
function lastResult(h: TestHarness): string {
	const results = h.results();
	const last = results.at(-1);
	assert.ok(last !== undefined, "the model got a tool result");
	return last.text;
}

/** The one JSON object a codemode tool result carries, as the model reads it. */
function jsonOf(text: string): Record<string, unknown> {
	return JSON.parse(text.slice(text.indexOf("{"))) as Record<string, unknown>;
}

/** The folder the script's one start call answered, and the session thing it named. */
async function start(h: TestHarness, args: Record<string, unknown>): Promise<Record<string, unknown>> {
	h.respond([
		fauxAssistantMessage(
			[
				fauxToolCall("codemode", {
					code: `return await tools.autoresearch_session_start(${JSON.stringify(args)});`,
				}),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([fauxText("Started.")]),
	]);
	assert.equal((await h.ask("Start AutoResearch.", context)).status, "done");
	return jsonOf(lastResult(h));
}

/** Runs `fn` with a session whose agent works in `location` (none: it works nowhere). */
async function withSession(
	location: { machine: string; folder: string } | undefined,
	fn: (h: TestHarness) => Promise<void>,
) {
	const h = await testHarness(
		t,
		{
			// The environments plugin's worker facet is what puts This device in the agent's holding, as it is in a Pi.
			plugins: [plugin, builtInPlugin("environments")],
			...(location === undefined
				? {}
				: { location: { machine: ids.thing(location.machine), folder: ids.folder(location.folder) } as never }),
		},
		context,
	);
	try {
		await fn(h);
	} finally {
		await h.close(context);
	}
}

/** This device's machine thing, as the session's folder is on it. */
async function thisDevice(): Promise<string> {
	const store = await thingsStore(t.host, context);
	const device = (await store.placesIn(store.pi, context)).find((row) => row.kind === "pi.environments.this-device");
	assert.ok(device !== undefined, "the test server has a This device thing");
	return device.thing;
}

beforeEach(async () => {
	folder = fs.mkdtempSync(path.join(tmpdir(), "autoresearch-start-"));
	plugin = copyPlugin();
	t = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
});

afterEach(async () => {
	try {
		await t?.close(context);
	} finally {
		fs.rmSync(folder, { recursive: true, force: true });
		fs.rmSync(plugin, { recursive: true, force: true });
	}
});

it("starts in the session's own folder, with no folder picked by hand", async () => {
	const machine = await thisDevice();
	await withSession({ machine, folder }, async (h) => {
		const started = await start(h, { name: "Sorting", metricName: "total_ms", metricUnit: "ms" });
		assert.equal(started.folder, folder);
		assert.equal(started.mode, "on");
		assert.equal((started.config as { workDir?: string }).workDir, folder);
		assert.ok(typeof started.session === "string" && started.session !== "", "answers the session thing");
		// The log says which metric its runs measure, as a person's own session would.
		const log = fs.readFileSync(path.join(folder, ".auto/log.jsonl"), "utf8");
		assert.match(log, /"type":"config"/);
		assert.match(log, /"metricName":"total_ms"/);
	});
});

it("reuses the session it started instead of making a second one", async () => {
	const machine = await thisDevice();
	await withSession({ machine, folder }, async (h) => {
		h.respond([
			fauxAssistantMessage(
				[
					fauxToolCall("codemode", {
						code:
							"const a = await tools.autoresearch_session_start({ name: 'Sorting', metricName: 'total_ms' }); " +
							"const b = await tools.autoresearch_session_start({ name: 'Sorting', metricName: 'total_ms' }); " +
							"return { a: a.session, b: b.session };",
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("Started.")]),
		]);
		assert.equal((await h.ask("Start AutoResearch.", context)).status, "done");
		const both = jsonOf(lastResult(h)) as { a: string; b: string };
		assert.equal(both.a, both.b);
	});
});

it("takes the folder the agent names instead of the session's own", async () => {
	const machine = await thisDevice();
	const other = fs.mkdtempSync(path.join(tmpdir(), "autoresearch-other-"));
	try {
		await withSession({ machine, folder }, async (h) => {
			const started = await start(h, { name: "Sorting", metricName: "total_ms", folder: other });
			assert.equal(started.folder, other);
			assert.equal((started.config as { workDir?: string }).workDir, other);
			assert.ok(fs.existsSync(path.join(other, ".auto/log.jsonl")), "the log is in the folder named");
			assert.ok(!fs.existsSync(path.join(folder, ".auto/log.jsonl")), "the session's own folder is untouched");
		});
	} finally {
		fs.rmSync(other, { recursive: true, force: true });
	}
});

it("writes the plan and the harness the agent gives, and puts the plan in its context", async () => {
	const machine = await thisDevice();
	await withSession({ machine, folder }, async (h) => {
		h.respond([
			fauxAssistantMessage(
				[
					fauxToolCall("codemode", {
						code:
							"const s = await tools.autoresearch_session_start({ name: 'Sorting', metricName: 'total_ms', metricUnit: 'ms' }); " +
							"return await tools.autoresearch_plan({ session: s.session, objective: 'sort ten thousand rows faster', " +
							"filesInScope: ['src/sort.ts'], offLimits: ['README.md'], constraints: ['the tests must pass'], " +
							"measure: 'echo \"METRIC total_ms=12\"', checks: 'exit 0' });",
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("Planned.")]),
		]);
		assert.equal((await h.ask("Plan it.", context)).status, "done");
		const plan = jsonOf(lastResult(h));
		assert.deepEqual([...(plan.written as string[])].sort(), [
			".auto/checks.sh",
			".auto/measure.sh",
			".auto/prompt.md",
		]);
		assert.deepEqual(plan.kept, []);
		assert.equal(plan.hasMeasure, true);
		assert.equal(plan.hasChecks, true);

		const prompt = fs.readFileSync(path.join(folder, ".auto/prompt.md"), "utf8");
		assert.match(prompt, /## Objective\nsort ten thousand rows faster/);
		assert.match(prompt, /- \*\*total_ms\*\* \(ms\), lower is better/);
		assert.match(prompt, /## Files in Scope\n- src\/sort\.ts/);
		assert.match(prompt, /## Off Limits\n- README\.md/);
		assert.match(prompt, /## Constraints\n- the tests must pass/);
		assert.match(fs.readFileSync(path.join(folder, ".auto/measure.sh"), "utf8"), /METRIC total_ms=12/);
		assert.ok(
			(fs.statSync(path.join(folder, ".auto/measure.sh")).mode & 0o111) !== 0,
			"the benchmark script the plan wrote is executable",
		);

		// The next request carries the plan it wrote.
		h.respond([fauxAssistantMessage([fauxText("The plan is the sort benchmark.")])]);
		assert.equal((await h.ask("What is the plan?", context)).status, "done");
		const section = h.sections().get("autoresearch") ?? "";
		assert.match(section, /AutoResearch plan/);
		assert.match(section, /sort ten thousand rows faster/);
	});
});

it("keeps the plan and the harness it already has, and rewrites them only when told to", async () => {
	const machine = await thisDevice();
	await withSession({ machine, folder }, async (h) => {
		h.respond([
			fauxAssistantMessage(
				[
					fauxToolCall("codemode", {
						code:
							"const s = await tools.autoresearch_session_start({ name: 'Sorting', metricName: 'total_ms' }); " +
							"await tools.autoresearch_plan({ session: s.session, objective: 'first objective', filesInScope: ['src/sort.ts'], " +
							"measure: 'echo \"METRIC total_ms=1\"' }); " +
							"return await tools.autoresearch_plan({ session: s.session, objective: 'second objective', " +
							"filesInScope: ['src/sort.ts'], measure: 'echo \"METRIC total_ms=2\"' });",
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("Planned.")]),
		]);
		assert.equal((await h.ask("Plan it twice.", context)).status, "done");
		const again = jsonOf(lastResult(h));
		assert.deepEqual(again.written, []);
		assert.deepEqual([...(again.kept as string[])].sort(), [".auto/measure.sh", ".auto/prompt.md"]);
		assert.match(fs.readFileSync(path.join(folder, ".auto/prompt.md"), "utf8"), /first objective/);
		assert.match(fs.readFileSync(path.join(folder, ".auto/measure.sh"), "utf8"), /METRIC total_ms=1/);

		// Told to replace, it rewrites the plan.
		h.respond([
			fauxAssistantMessage(
				[
					fauxToolCall("codemode", {
						code:
							"const s = await tools.autoresearch_session_start({ name: 'Sorting', metricName: 'total_ms' }); " +
							"return await tools.autoresearch_plan({ session: s.session, objective: 'replaced objective', " +
							"filesInScope: ['src/sort.ts'], replace: true });",
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("Replaced.")]),
		]);
		assert.equal((await h.ask("Replace the plan.", context)).status, "done");
		const replaced = jsonOf(lastResult(h));
		assert.deepEqual(replaced.written, [".auto/prompt.md"]);
		assert.match(fs.readFileSync(path.join(folder, ".auto/prompt.md"), "utf8"), /replaced objective/);
	});
});

it("writes the secondary metrics the agent names into the plan", async () => {
	const machine = await thisDevice();
	await withSession({ machine, folder }, async (h) => {
		h.respond([
			fauxAssistantMessage(
				[
					fauxToolCall("codemode", {
						code:
							"const s = await tools.autoresearch_session_start({ name: 'Sorting', metricName: 'total_ms' }); " +
							"return await tools.autoresearch_plan({ session: s.session, objective: 'faster', filesInScope: ['src/sort.ts'], " +
							"secondaryMetrics: [{ name: 'gpu_ms', unit: 'ms', direction: 'lower' }] });",
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("Planned.")]),
		]);
		assert.equal((await h.ask("Plan it.", context)).status, "done");
		const prompt = fs.readFileSync(path.join(folder, ".auto/prompt.md"), "utf8");
		assert.match(prompt, /- \*\*Secondary\*\*: gpu_ms \(ms\) lower is better/);
	});
});

it("pauses the loop itself once the segment reaches maxIterations", async () => {
	const machine = await thisDevice();
	git(folder, "init", "-q");
	git(folder, "config", "user.email", "agent@example.test");
	git(folder, "config", "user.name", "Test Agent");
	fs.writeFileSync(path.join(folder, "work.txt"), "start\n");
	git(folder, "add", "-A");
	git(folder, "commit", "-q", "-m", "initial");
	fs.mkdirSync(path.join(folder, ".auto"), { recursive: true });
	fs.writeFileSync(path.join(folder, ".auto/measure.sh"), '#!/usr/bin/env bash\necho "METRIC total_ms=10"\n');
	fs.chmodSync(path.join(folder, ".auto/measure.sh"), 0o755);
	await withSession({ machine, folder }, async (h) => {
		h.respond([
			fauxAssistantMessage(
				[
					fauxToolCall("codemode", {
						code:
							"const s = await tools.autoresearch_session_start({ name: 'Sorting', metricName: 'total_ms', maxIterations: 1 }); " +
							"const run = await tools.autoresearch_experiment({ session: s.session, description: 'baseline' }); " +
							"const status = await tools.autoresearch_status({ session: s.session }); " +
							"return { run: run.status, mode: status.mode, text: run.summary };",
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("Done.")]),
		]);
		assert.equal((await h.ask("Run it.", context)).status, "done");
		const answer = jsonOf(lastResult(h));
		assert.equal(answer.run, "keep");
		assert.equal(answer.mode, "paused", "the session says paused once the limit is reached");
		assert.match(String(answer.text), /Maximum experiments reached \(1\)/);
	});
});
it("gives another folder its own session thing instead of re-pointing the first", async () => {
	const machine = await thisDevice();
	const other = fs.mkdtempSync(path.join(tmpdir(), "autoresearch-other-"));
	try {
		await withSession({ machine, folder }, async (h) => {
			h.respond([
				fauxAssistantMessage(
					[
						fauxToolCall("codemode", {
							code:
								"const a = await tools.autoresearch_session_start({ name: 'First', metricName: 'first_ms' }); " +
								"const b = await tools.autoresearch_session_start({ name: 'Second', metricName: 'second_ms', folder: " +
								JSON.stringify(other) +
								" }); " +
								"return { a: a.session, b: b.session, aFolder: a.folder, bFolder: b.folder };",
						}),
					],
					{ stopReason: "toolUse" },
				),
				fauxAssistantMessage([fauxText("Done.")]),
			]);
			assert.equal((await h.ask("Start in two folders.", context)).status, "done");
			const both = jsonOf(lastResult(h)) as { a: string; b: string; aFolder: string; bFolder: string };
			assert.notEqual(both.a, both.b, "a second folder gets its own session thing");
			assert.equal(both.aFolder, folder);
			assert.equal(both.bFolder, other);
			// The first folder's log still holds the first session's config: it was not re-pointed at the other folder.
			const first = fs.readFileSync(path.join(folder, ".auto/log.jsonl"), "utf8");
			assert.match(first, /"metricName":"first_ms"/);
			assert.equal(first.includes("second_ms"), false);
			const second = fs.readFileSync(path.join(other, ".auto/log.jsonl"), "utf8");
			assert.match(second, /"metricName":"second_ms"/);
		});
	} finally {
		fs.rmSync(other, { recursive: true, force: true });
	}
});

it("adopts the person's empty session thing here instead of making a second one", async () => {
	const machine = await thisDevice();
	await withSession({ machine, folder }, async (h) => {
		const store = await thingsStore(t.host, context);
		const who = await owner(t, context);
		// A person made one with "+ New": it holds no folder and the default settings.
		const empty = await store.make(
			{
				kind: AutoResearchSessionKind.name,
				workspace: h.workspace,
				name: "AutoResearch session",
				input: {},
				by: { kind: "person", person: who.person },
			},
			context,
		);
		const started = await start(h, { name: "Sorting", metricName: "total_ms", metricUnit: "ms" });
		assert.equal(started.session, empty, "the thing the person made is the session");
		assert.equal(started.folder, folder);
		assert.equal(started.mode, "on");
		assert.equal((started.config as { workDir?: string }).workDir, folder);
		assert.equal((started.projection as { ready?: boolean }).ready, true, "the projection reads the folder's log");
	});
});

it("makes a new thing for another folder and never re-points the one that holds the first", async () => {
	const machine = await thisDevice();
	const other = fs.mkdtempSync(path.join(tmpdir(), "autoresearch-other-"));
	try {
		await withSession({ machine, folder }, async (h) => {
			const store = await thingsStore(t.host, context);
			const who = await owner(t, context);
			const empty = await store.make(
				{
					kind: AutoResearchSessionKind.name,
					workspace: h.workspace,
					name: "AutoResearch session",
					input: {},
					by: { kind: "person", person: who.person },
				},
				context,
			);
			const first = await start(h, { name: "First", metricName: "first_ms" });
			assert.equal(first.session, empty, "the empty thing is adopted for the first folder");
			const second = await start(h, { name: "Second", metricName: "second_ms", folder: other });
			assert.notEqual(second.session, first.session, "another folder gets a thing of its own");
			assert.equal(second.folder, other);
			assert.match(fs.readFileSync(path.join(folder, ".auto/log.jsonl"), "utf8"), /"metricName":"first_ms"/);
			assert.match(fs.readFileSync(path.join(other, ".auto/log.jsonl"), "utf8"), /"metricName":"second_ms"/);
		});
	} finally {
		fs.rmSync(other, { recursive: true, force: true });
	}
});

it("puts what the log says has been tried into the plan the agent reads", async () => {
	const machine = await thisDevice();
	git(folder, "init", "-q");
	git(folder, "config", "user.email", "agent@example.test");
	git(folder, "config", "user.name", "Test Agent");
	fs.writeFileSync(path.join(folder, "work.txt"), "start\n");
	git(folder, "add", "-A");
	git(folder, "commit", "-q", "-m", "initial");
	fs.mkdirSync(path.join(folder, ".auto"), { recursive: true });
	fs.writeFileSync(path.join(folder, ".auto/measure.sh"), '#!/usr/bin/env bash\necho "METRIC total_ms=10"\n');
	fs.chmodSync(path.join(folder, ".auto/measure.sh"), 0o755);
	await withSession({ machine, folder }, async (h) => {
		h.respond([
			fauxAssistantMessage(
				[
					fauxToolCall("codemode", {
						code:
							"const s = await tools.autoresearch_session_start({ name: 'Sorting', metricName: 'total_ms', metricUnit: 'ms' }); " +
							"await tools.autoresearch_plan({ session: s.session, objective: 'faster', filesInScope: ['work.txt'] }); " +
							"return await tools.autoresearch_experiment({ session: s.session, description: 'baseline, no code change' });",
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("Ran.")]),
		]);
		assert.equal((await h.ask("Start and run the baseline.", context)).status, "done");
		// The plan file still says nothing was tried; the plan the agent reads says what the run did.
		assert.match(fs.readFileSync(path.join(folder, ".auto/prompt.md"), "utf8"), /- Nothing yet\./);
		h.respond([fauxAssistantMessage([fauxText("Tried the baseline.")])]);
		assert.equal((await h.ask("What has been tried?", context)).status, "done");
		const section = h.sections().get("autoresearch") ?? "";
		assert.match(section, /## What's Been Tried\n- #1 keep 10ms \([0-9a-f]{7}\) — baseline, no code change/);
		assert.equal(section.includes("Nothing yet"), false);
	});
});

it("uses the folder's defaults for the fields a start leaves out, and explicit args win", async () => {
	const machine = await thisDevice();
	await withSession({ machine, folder }, async (h) => {
		h.respond([
			fauxAssistantMessage(
				[
					fauxToolCall("codemode", {
						code:
							`const saved = await tools.autoresearch_defaults_set({ folder: ${JSON.stringify(folder)}, name: "Default objective", metricName: "view_ms", metricUnit: "ms", maxIterations: 5 }); ` +
							"const started = await tools.autoresearch_session_start({}); " +
							"return { savedFolder: saved.folder, config: started.config, mode: started.mode };",
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("Started.")]),
		]);
		assert.equal((await h.ask("Start with the folder's defaults.", context)).status, "done");
		const started = jsonOf(lastResult(h)) as { config: Record<string, unknown>; mode: string };
		assert.equal(started.config.name, "Default objective");
		assert.equal(started.config.metricName, "view_ms");
		assert.equal(started.config.maxIterations, 5);
		assert.equal(started.mode, "on");

		// What the call says itself still wins over the defaults.
		h.respond([
			fauxAssistantMessage(
				[
					fauxToolCall("codemode", {
						code:
							"const started = await tools.autoresearch_session_start({ name: 'Explicit objective', metricName: 'other_ms' }); " +
							"return started.config;",
					}),
				],
				{ stopReason: "toolUse" },
			),
			fauxAssistantMessage([fauxText("Done.")]),
		]);
		assert.equal((await h.ask("Override it.", context)).status, "done");
		const explicit = jsonOf(lastResult(h)) as Record<string, unknown>;
		assert.equal(explicit.name, "Explicit objective");
		assert.equal(explicit.metricName, "other_ms");
		assert.equal(explicit.maxIterations, 5, "a field the call leaves out still comes from the defaults");
	});
});

it("starts with nothing given and names what the agent must ask the person", async () => {
	const machine = await thisDevice();
	await withSession({ machine, folder }, async (h) => {
		const started = (await start(h, {})) as {
			session?: string;
			folder?: string;
			mode?: string;
			missing?: string[];
			ask?: string;
		};
		assert.ok(typeof started.session === "string" && started.session !== "", "the session starts anyway");
		assert.equal(started.folder, folder);
		assert.equal(started.mode, "on");
		assert.deepEqual(started.missing, ["name", "metricName"]);
		assert.match(String(started.ask), /Ask the person for what is missing \(name, metricName\)/);
		assert.match(String(started.ask), /one or two questions at a time/);
	});
});
it("asks for a folder when the session works nowhere", async () => {
	await withSession(undefined, async (h) => {
		const started = await start(h, { name: "Sorting", metricName: "total_ms" });
		assert.match(String(started.error), /works in no folder/);
		assert.equal(started.session, undefined);
	});
});

// The agent starts AutoResearch by itself, as the person asks: autoresearch_session_start makes this session's
// AutoResearch session thing, points it at the session's own folder without a person picking one, turns the loop on, and
// reuses the thing it made when it is called again. The folder it writes is the one the session works in, unless the
// agent names another.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	ids,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";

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
	return jsonOf(h.results()[0]!.text);
}

/** Runs `fn` with a session whose agent works in `location` (none: it works nowhere). */
async function withSession(
	location: { machine: string; folder: string } | undefined,
	fn: (h: TestHarness) => Promise<void>,
) {
	const h = await testHarness(
		t,
		{
			plugins: [plugin],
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
		const both = jsonOf(h.results()[0]!.text) as { a: string; b: string };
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

it("asks for a folder when the session works nowhere", async () => {
	await withSession(undefined, async (h) => {
		const started = await start(h, { name: "Sorting", metricName: "total_ms" });
		assert.match(String(started.error), /works in no folder/);
		assert.equal(started.session, undefined);
	});
});

// One experiment attempt, end to end, in a disposable git repository on this machine: a real benchmark script, a real
// commit, a real attempt ref, and the log line the model and the page read.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import type { SessionConfig } from "../contract.ts";
import { ExperimentRefused, type MachineRunner, runExperiment } from "../runner.ts";

/** A MachineRunner over this machine's own processes and files, so the test runs the real thing. */
function localMachine(): MachineRunner {
	return {
		exec: (argv, options) =>
			new Promise((resolve, reject) => {
				const child = spawn(argv[0], argv.slice(1), { cwd: options.cwd, env: process.env });
				let timedOut = false;
				const timer = setTimeout(() => {
					timedOut = true;
					child.kill("SIGKILL");
				}, options.timeoutMs);
				child.stdout.on("data", (bytes: Buffer) => options.onOutput(bytes.toString("utf8")));
				child.stderr.on("data", (bytes: Buffer) => options.onOutput(bytes.toString("utf8")));
				child.on("error", (error) => {
					clearTimeout(timer);
					reject(error);
				});
				child.on("close", (code) => {
					clearTimeout(timer);
					resolve({ exitCode: code ?? 1, timedOut });
				});
			}),
		readText: async (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined),
		exists: async (file) => fs.existsSync(file),
		appendText: async (file, text) => {
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.appendFileSync(file, text);
		},
		writeText: async (file, text) => {
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file, text);
		},
		now: () => Date.now(),
	};
}

function git(cwd: string, ...args: string[]): string {
	const result = require_git(cwd, args);
	return result;
}

function require_git(cwd: string, args: readonly string[]): string {
	// eslint-free synchronous git for test setup only.
	const out = spawnSyncGit(cwd, args);
	if (out.code !== 0) throw new Error(`git ${args.join(" ")}: ${out.output}`);
	return out.output.trim();
}

function spawnSyncGit(cwd: string, args: readonly string[]) {
	const { spawnSync } = require("node:child_process") as typeof import("node:child_process");
	const result = spawnSync("git", [...args], { cwd, encoding: "utf8" });
	return { code: result.status ?? 1, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
}

const require = (await import("node:module")).createRequire(import.meta.url);

let repo: string;

function config(over: Partial<SessionConfig> = {}): SessionConfig {
	return {
		workDir: repo,
		name: "Test session",
		metricName: "total_ms",
		metricUnit: "ms",
		direction: "lower",
		objectives: [],
		selectionStrategy: "geomean",
		...over,
	};
}

function writeScript(name: string, body: string): void {
	fs.mkdirSync(path.join(repo, ".auto"), { recursive: true });
	const file = path.join(repo, ".auto", name);
	fs.writeFileSync(file, `#!/usr/bin/env bash\n${body}`);
	fs.chmodSync(file, 0o755);
}

function writeMeasure(metric: string): void {
	writeScript("measure.sh", `echo "METRIC total_ms=${metric}"\n`);
}

beforeEach(() => {
	repo = fs.mkdtempSync(path.join(tmpdir(), "autoresearch-runner-"));
	git(repo, "init", "-q");
	git(repo, "config", "user.email", "agent@example.test");
	git(repo, "config", "user.name", "Test Agent");
	fs.writeFileSync(path.join(repo, "work.txt"), "start\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-q", "-m", "initial");
});

afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

it("keeps the first measurement, commits the code, and logs the run", async () => {
	writeMeasure("10");
	fs.writeFileSync(path.join(repo, "work.txt"), "better\n");
	const result = await runExperiment(localMachine(), config(), "on", { description: "first attempt" });
	assert.equal(result.status, "keep");
	assert.equal(result.metric, 10);
	assert.equal(result.run, 1);
	assert.match(result.summary, /✅ KEEP #1/);
	const log = fs.readFileSync(path.join(repo, ".auto/log.jsonl"), "utf8").trim().split("\n");
	assert.equal(log.length, 1);
	const entry = JSON.parse(log[0]) as Record<string, unknown>;
	assert.equal(entry.status, "keep");
	assert.equal(entry.metric, 10);
	assert.equal(entry.metricName, "total_ms");
	const subject = git(repo, "log", "-1", "--format=%s");
	assert.equal(subject, "first attempt");
	assert.equal(git(repo, "log", "-1", "--format=%s", "--", ".auto").includes("first attempt"), false);
});

it("discards a worse run, saves the attempt under a ref, and puts the code back", async () => {
	writeMeasure("10");
	await runExperiment(localMachine(), config(), "on", { description: "baseline" });
	writeMeasure("12");
	fs.writeFileSync(path.join(repo, "work.txt"), "slower\n");
	fs.writeFileSync(path.join(repo, "untracked.txt"), "kept\n");
	const result = await runExperiment(localMachine(), config(), "on", { description: "slower attempt" });
	assert.equal(result.status, "discard");
	assert.match(result.summary, /– DISCARD #2/);
	assert.match(result.summary, /did not beat best 10ms/);
	assert.equal(fs.readFileSync(path.join(repo, "work.txt"), "utf8"), "start\n");
	assert.equal(fs.existsSync(path.join(repo, "untracked.txt")), true, "untracked work is never deleted");
	const refs = git(repo, "for-each-ref", "--format=%(refname)", "refs/autoresearch/attempts");
	assert.equal(refs.includes("refs/autoresearch/attempts/2"), true);
});

it("a failing benchmark is a crash and does not log a metric", async () => {
	writeScript("measure.sh", "echo boom >&2\nexit 3\n");
	const result = await runExperiment(localMachine(), config(), "on", { description: "broken" });
	assert.equal(result.status, "crash");
	assert.equal(result.metric, 0);
	assert.match(result.summary, /💥 CRASH #1/);
	const entry = JSON.parse(fs.readFileSync(path.join(repo, ".auto/log.jsonl"), "utf8").trim()) as Record<
		string,
		unknown
	>;
	assert.equal(entry.status, "crash");
	assert.deepEqual(entry.metrics, {});
});

it("failed checks are checks_failed and keep the measured value", async () => {
	writeMeasure("8");
	writeScript("checks.sh", "exit 1\n");
	const result = await runExperiment(localMachine(), config(), "on", { description: "checks fail" });
	assert.equal(result.status, "checks_failed");
	assert.equal(result.metric, 8);
	assert.match(result.summary, /⚠️ CHECKS FAILED #1/);
});

it("refuses output without the required METRIC line and leaves the tree alone", async () => {
	writeScript("measure.sh", "echo done\n");
	fs.writeFileSync(path.join(repo, "work.txt"), "changed\n");
	await assert.rejects(
		() => runExperiment(localMachine(), config(), "on", { description: "no metric" }),
		(error: unknown) => error instanceof ExperimentRefused && /Incompatible benchmark output/.test(error.message),
	);
	assert.equal(fs.existsSync(path.join(repo, ".auto/log.jsonl")), false);
	assert.equal(fs.readFileSync(path.join(repo, "work.txt"), "utf8"), "changed\n");
});

it("refuses a custom command while the measure script exists, and a session past its limit", async () => {
	writeMeasure("10");
	await assert.rejects(
		() =>
			runExperiment(localMachine(), config(), "on", {
				description: "chained",
				command: "evil.py; .auto/measure.sh",
			}),
		(error: unknown) =>
			error instanceof ExperimentRefused && /run it instead of a custom command/.test(error.message),
	);
	await runExperiment(localMachine(), config({ maxIterations: 1 }), "on", { description: "only one" });
	await assert.rejects(
		() => runExperiment(localMachine(), config({ maxIterations: 1 }), "on", { description: "too many" }),
		(error: unknown) => error instanceof ExperimentRefused && /already has 1 of 1 experiments/.test(error.message),
	);
});

it("refuses before running when git has no author identity, and logs nothing", async () => {
	writeMeasure("10");
	git(repo, "config", "--unset", "user.email");
	git(repo, "config", "--unset", "user.name");
	await assert.rejects(
		() => runExperiment(localMachine(), config(), "on", { description: "no identity" }),
		(error: unknown) =>
			error instanceof ExperimentRefused &&
			/user\.name/.test(error.message) &&
			/user\.email/.test(error.message) &&
			/Nothing was run or logged/.test(error.message),
	);
	assert.equal(fs.existsSync(path.join(repo, ".auto/log.jsonl")), false, "nothing was logged");
});

it("a commit that fails is never logged as a keep", async () => {
	writeMeasure("10");
	fs.writeFileSync(path.join(repo, "work.txt"), "better\n");
	const hook = path.join(repo, ".git", "hooks", "pre-commit");
	fs.writeFileSync(hook, "#!/usr/bin/env bash\nexit 1\n");
	fs.chmodSync(hook, 0o755);
	await assert.rejects(
		() => runExperiment(localMachine(), config(), "on", { description: "commit fails" }),
		(error: unknown) => error instanceof ExperimentRefused && /git commit failed/.test(error.message),
	);
	assert.equal(fs.existsSync(path.join(repo, ".auto/log.jsonl")), false, "no keep was logged");
	assert.equal(git(repo, "log", "-1", "--format=%s"), "initial", "no commit was made");
});

it("reports the spread its samples showed and pauses the loop at the limit", async () => {
	writeScript("measure.sh", 'echo "METRIC total_ms=44"; echo "METRIC total_ms=47"; echo "METRIC total_ms=50"\n');
	const result = await runExperiment(localMachine(), config({ maxIterations: 1 }), "on", { description: "noisy" });
	assert.match(result.summary, /median of 3 samples, spread 44ms–50ms/);
	assert.match(result.summary, /Maximum experiments reached \(1\): the loop is paused/);
	assert.equal(result.mode, "paused");
});
it("repeats the baseline benchmark until it has three samples and takes their median", async () => {
	// Each round measures a different value, as a noisy machine would: 45, 50, 55.
	writeScript(
		"measure.sh",
		'n=$(cat .auto/count 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > .auto/count; echo "METRIC total_ms=$((40 + n * 5))"\n',
	);
	const result = await runExperiment(localMachine(), config(), "on", { description: "baseline" });
	assert.equal(result.status, "keep");
	assert.equal(result.metric, 50, "the median of the three rounds");
	assert.equal(result.summary.includes("spread 45ms–55ms"), true);
	assert.match(result.summary, /The baseline benchmark ran 3 times/);
	const entry = JSON.parse(fs.readFileSync(path.join(repo, ".auto/log.jsonl"), "utf8").trim()) as {
		asi?: Record<string, unknown>;
	};
	assert.equal(entry.asi?.baseline_repeats, 3);
	assert.deepEqual(entry.asi?.spread, { min: 45, max: 55, samples: 3 });
});

it("does not repeat a baseline whose benchmark already printed three samples", async () => {
	writeScript("measure.sh", 'echo "METRIC total_ms=44"; echo "METRIC total_ms=47"; echo "METRIC total_ms=50"\n');
	const result = await runExperiment(localMachine(), config(), "on", { description: "baseline" });
	assert.equal(result.metric, 47, "the median of the three samples");
	assert.equal(fs.existsSync(path.join(repo, ".auto/count")), false);
	assert.equal(result.summary.includes("The baseline benchmark ran"), false);
});

it("keeps the full output on disk and only the tail in the answer", async () => {
	writeScript("measure.sh", "for i in $(seq 1 30); do echo line-$i; done\necho 'METRIC total_ms=10'\n");
	const result = await runExperiment(localMachine(), config(), "on", { description: "noisy" });
	const full = fs.readFileSync(path.join(repo, ".auto/logs/run-1.log"), "utf8");
	assert.match(full, /line-1\n/);
	assert.equal(result.output.includes("line-1\n"), false);
	assert.match(result.output, /METRIC total_ms=10/);
});

it("times a benchmark out as a crash and says so", async () => {
	writeScript("measure.sh", "sleep 5\necho 'METRIC total_ms=10'\n");
	const result = await runExperiment(localMachine(), config(), "on", {
		description: "too slow",
		timeoutSeconds: 1,
	});
	assert.equal(result.status, "crash");
	assert.match(result.summary, /⏰ TIMEOUT after/);
	const entry = JSON.parse(fs.readFileSync(path.join(repo, ".auto/log.jsonl"), "utf8").trim()) as {
		asi?: Record<string, unknown>;
	};
	assert.match(String(entry.asi?.rollback_reason), /benchmark timeout/);
});

it("keeps a pareto specialist on its own frontier branch and prunes the one it dominated", async () => {
	writeScript("measure.sh", "echo 'METRIC c1_tps=100'\necho 'METRIC ttft_ms=100'\n");
	const pareto = config({
		metricName: "c1_tps",
		metricUnit: "tok/s",
		direction: "higher",
		selectionStrategy: "pareto",
		objectives: [
			{ name: "c1_tps", unit: "tok/s", direction: "higher" },
			{ name: "ttft_ms", unit: "ms", direction: "lower" },
		],
	});
	await runExperiment(localMachine(), pareto, "on", { description: "balanced" });
	writeScript("measure.sh", "echo 'METRIC c1_tps=90'\necho 'METRIC ttft_ms=50'\n");
	const specialist = await runExperiment(localMachine(), pareto, "on", { description: "low ttft" });
	assert.equal(specialist.status, "keep");
	const branches = git(repo, "branch", "--format=%(refname:short)");
	assert.equal(branches.includes("autoresearch/frontier/run-2"), true);
	writeScript("measure.sh", "echo 'METRIC c1_tps=80'\necho 'METRIC ttft_ms=200'\n");
	const worse = await runExperiment(localMachine(), pareto, "on", { description: "worse on both" });
	assert.equal(worse.status, "discard");
	assert.match(worse.summary, /dominated by frontier/);
});

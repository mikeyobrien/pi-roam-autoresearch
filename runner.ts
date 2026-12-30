// One experiment run, ported from upstream `index.ts` and driven through an injected runner: the benchmark and checks
// run on the session's machine, the log is appended there, and git is touched only on keep or to revert a non-keep.
// Upstream provenance and license: see `engine/NOTICE.md`.

import type { Mode, SessionConfig } from "./contract.ts";
import { type Exec, restoreLastKeptCode, SESSION_FILE_EXCLUDES } from "./engine/attempts.ts";
import { computeConfidence, currentResults, findBaselineMetric } from "./engine/confidence.ts";
import { hasAutoresearchConfigHeader, type ReconstructedRun, reconstructJsonlState } from "./engine/jsonl.ts";
import {
	EXPERIMENT_MAX_BYTES,
	EXPERIMENT_MAX_LINES,
	formatNum,
	parseMetricSamples,
	spreadOf,
	truncateTail,
} from "./engine/metrics.ts";
import { AUTO_DIR } from "./engine/paths.ts";
import { formatDuration, summarizeTiming, TimingCollector, timingSummary } from "./engine/timing.ts";
import { selectExperimentTips } from "./engine/tips.ts";
import {
	decideExperiment,
	parseExperimentMetrics,
	requiredMetricProblem,
	type VerdictSession,
} from "./engine/verdict.ts";

/** The exit of one command the runner started. */
export interface RunExit {
	exitCode: number;
	timedOut: boolean;
}

/** What the runner needs from the machine the session works on. Everything is injected, so tests run without one. */
export interface MachineRunner {
	/** Runs one argv in `cwd`, handing every decoded chunk of output to `onOutput`. */
	exec(
		argv: readonly string[],
		options: { cwd: string; timeoutMs: number; onOutput: (text: string) => void },
	): Promise<RunExit>;
	/** The file's text, or undefined when it does not exist. */
	readText(path: string): Promise<string | undefined>;
	/** Whether the path exists. */
	exists(path: string): Promise<boolean>;
	/** Appends text, creating the file's folder when missing. */
	appendText(path: string, text: string): Promise<void>;
	/** Writes text, creating the file's folder when missing. */
	writeText(path: string, text: string): Promise<void>;
	now(): number;
}

/** What one experiment attempt asks for. */
export interface ExperimentRequest {
	description: string;
	hypothesis?: string;
	command?: string;
	timeoutSeconds?: number;
	keep_on_tie?: boolean;
	revisits_run?: number;
	asi?: Record<string, unknown>;
}

/** The outcome of one attempt, as the tool answers it. */
export interface ExperimentResult {
	run: number;
	status: "keep" | "discard" | "crash" | "checks_failed";
	metric: number;
	summary: string;
	output: string;
	git?: string;
	mode: Mode;
}

/** A refusal: nothing ran, nothing was logged. */
export class ExperimentRefused extends Error {
	override readonly name = "ExperimentRefused";
}

const DEFAULT_TIMEOUT_SECONDS = 600;
/** Samples the baseline's primary metric needs before the baseline is taken: a single round on a loaded machine lies. */
const BASELINE_SAMPLES = 3;
const GIT_TIMEOUT_MS = 10_000;
const CHECKS_MAX_LINES = 80;

/** The measure script's path inside the folder: `.auto/measure.sh`, or the legacy `autoresearch.sh`. */
export const MEASURE_SCRIPT = `${AUTO_DIR}/measure.sh`;
export const CHECKS_SCRIPT = `${AUTO_DIR}/checks.sh`;
export const LOG_FILE = `${AUTO_DIR}/log.jsonl`;
export const RUN_LOG_DIR = `${AUTO_DIR}/logs`;

/**
 * Whether a command's primary purpose is running the benchmark script: harmless prefixes (env vars, env/time/nice)
 * stripped, then the benchmark script as the first real command. Rejects chaining tricks like `evil.py; measure.sh`.
 */
export function isMeasureScriptCommand(command: string): boolean {
	let cmd = command.trim();
	cmd = cmd.replace(/^(?:\w+=\S*\s+)+/, "");
	let prev: string;
	do {
		prev = cmd;
		cmd = cmd.replace(/^(?:env|time|nice|nohup)(?:\s+-\S+(?:\s+\d+)?)*\s+/, "");
	} while (cmd !== prev);
	return /^(?:(?:bash|sh|source)\s+(?:-\w+\s+)*)?(?:\/|\.{1,2}\/|[\w.-]+\/)*(?:autoresearch\.sh|\.auto\/measure\.sh)(?:\s|$)/.test(
		cmd,
	);
}

/** The JSONL entry of one logged run, exactly as upstream writes it. */
export function runEntry(
	run: number,
	state: { metricName: string; metricUnit: string; direction: "lower" | "higher"; segment: number },
	record: {
		commit: string;
		metric: number;
		metrics: Record<string, number>;
		status: string;
		description: string;
		timestamp: number;
		confidence: number | null;
		asi?: Record<string, unknown>;
		timing: unknown;
	},
): Record<string, unknown> {
	return {
		run,
		commit: record.commit,
		metric: record.metric,
		metrics: record.metrics,
		status: record.status,
		description: record.description,
		timestamp: record.timestamp,
		segment: state.segment,
		confidence: record.confidence,
		...(record.asi === undefined ? {} : { asi: record.asi }),
		timing: record.timing,
		metricName: state.metricName,
		metricUnit: state.metricUnit,
		direction: state.direction,
	};
}

/** Runs one attempt: benchmark, checks, verdict, git, log, and the text the model reads. */
export async function runExperiment(
	machine: MachineRunner,
	config: SessionConfig,
	mode: Mode,
	request: ExperimentRequest,
): Promise<ExperimentResult> {
	if (config.workDir === undefined)
		throw new ExperimentRefused("this session has no folder set; call autoresearch_experiment_set first");
	const workDir = config.workDir;

	const git: Exec = async (cmd, args, opts) => {
		let text = "";
		const exit = await machine.exec([cmd, ...args], {
			cwd: opts.cwd,
			timeoutMs: opts.timeout,
			onOutput: (chunk) => {
				text += chunk;
			},
		});
		return { code: exit.exitCode, stdout: text, stderr: "" };
	};

	const logText = (await machine.readText(`${workDir}/${LOG_FILE}`)) ?? "";
	const reconstructed = reconstructJsonlState(logText);
	// A log with a config header says which metric its runs measured; a log without one (a folder from an older
	// session, or one written by hand) is read with the session's own settings.
	const headed = hasAutoresearchConfigHeader(logText);
	const session: VerdictSession = {
		results: reconstructed.results,
		currentSegment: reconstructed.currentSegment,
		metricName: headed ? reconstructed.metricName : config.metricName,
		metricUnit: headed ? reconstructed.metricUnit : config.metricUnit,
		bestDirection: headed ? reconstructed.bestDirection : config.direction,
		objectives: reconstructed.objectives.length > 0 ? reconstructed.objectives : config.objectives,
		selectionStrategy: reconstructed.selectionStrategy ?? config.selectionStrategy,
		maxRegressionPercent: reconstructed.maxRegressionPercent ?? config.maxRegressionPercent ?? null,
	};

	const segmentRuns = currentResults(reconstructed.results, session.currentSegment).length;
	const limit = config.maxIterations ?? reconstructed.maxIterations ?? null;
	if (limit !== null && segmentRuns >= limit)
		throw new ExperimentRefused(
			`the segment already has ${segmentRuns} of ${limit} experiments; call autoresearch_experiment_set to start a new segment`,
		);

	const hasMeasureScript = await machine.exists(`${workDir}/${MEASURE_SCRIPT}`);
	const command = request.command?.trim() || (hasMeasureScript ? `./${MEASURE_SCRIPT}` : "");
	if (command === "")
		throw new ExperimentRefused(
			`no command was given and ${MEASURE_SCRIPT} does not exist: call autoresearch_plan to write it, or pass command`,
		);
	if (hasMeasureScript && !isMeasureScriptCommand(command))
		throw new ExperimentRefused(
			`${MEASURE_SCRIPT} exists: run it instead of a custom command, or omit command to run ./${MEASURE_SCRIPT}`,
		);

	// A keep is a commit: without a repository and an author identity there is none to make, and a run that cannot be
	// committed must not be logged as one. Said up front, before the benchmark runs.
	const gitCheck = await gitCommitProblem(git, workDir);
	if (gitCheck.problem !== undefined) throw new ExperimentRefused(`${gitCheck.problem} Nothing was run or logged.`);

	const timeoutMs = (request.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS) * 1000;
	const startedAt = machine.now();
	const timing = new TimingCollector(startedAt);
	let output = "";
	// The baseline is the measurement every later delta is read against, so it is not taken from one round on a
	// loaded machine: the benchmark runs again until the primary metric has BASELINE_SAMPLES samples (a script that
	// prints its own repeats needs one round), and the median of them is the baseline.
	const baselineRun = findBaselineMetric(reconstructed.results, session.currentSegment) === null;
	let metricOutput = "";
	let runExit: { exitCode: number; timedOut: boolean } = { exitCode: 0, timedOut: false };
	let baselineRepeats = 0;
	const runStartedAt = machine.now();
	for (;;) {
		let round = "";
		const exit = await machine.exec(["bash", "-c", command], {
			cwd: workDir,
			timeoutMs,
			onOutput: (chunk) => {
				round += chunk;
				timing.feed(chunk, "stdout", machine.now());
			},
		});
		baselineRepeats++;
		output = round;
		metricOutput += `${round}\n`;
		runExit = exit;
		if (!baselineRun || exit.exitCode !== 0 || exit.timedOut) break;
		if ((parseMetricSamples(metricOutput).get(session.metricName)?.length ?? 0) >= BASELINE_SAMPLES) break;
		if (baselineRepeats >= BASELINE_SAMPLES) break;
	}
	const runEndedAt = machine.now();
	timing.spans.push({ name: "experiment", startedAt: runStartedAt, endedAt: runEndedAt, source: "automatic" });
	const durationSeconds = (runEndedAt - runStartedAt) / 1000;
	const benchmarkPassed = runExit.exitCode === 0 && !runExit.timedOut;

	let checksPass: boolean | null = null;
	let checksTimedOut = false;
	let checksOutput = "";
	let checksDuration = 0;
	if (benchmarkPassed && (await machine.exists(`${workDir}/${CHECKS_SCRIPT}`))) {
		const checksStartedAt = machine.now();
		const checksExit = await machine.exec(["bash", `${workDir}/${CHECKS_SCRIPT}`], {
			cwd: workDir,
			timeoutMs,
			onOutput: (chunk) => {
				checksOutput += chunk;
				timing.feed(chunk, "stdout", machine.now());
			},
		});
		const checksEndedAt = machine.now();
		timing.spans.push({ name: "checks", startedAt: checksStartedAt, endedAt: checksEndedAt, source: "automatic" });
		checksTimedOut = checksExit.timedOut;
		checksPass = checksExit.exitCode === 0 && !checksTimedOut;
		checksDuration = (checksEndedAt - checksStartedAt) / 1000;
	}

	timing.finish(runEndedAt);
	const runTiming = { ...summarizeTiming(timing.spans), warnings: timing.warnings };
	const parsed = parseExperimentMetrics(metricOutput, session.metricName);
	const samples = parseMetricSamples(metricOutput);
	const problem = benchmarkPassed && checksPass !== false ? requiredMetricProblem(session, parsed) : null;
	if (problem !== null) {
		const tail = truncateTail(output, { maxLines: EXPERIMENT_MAX_LINES, maxBytes: EXPERIMENT_MAX_BYTES });
		throw new ExperimentRefused(
			`${problem} Not logged: nothing was committed or reverted. Fix the benchmark output and run the experiment again.\n\n${tail.content}`,
		);
	}

	const verdict = decideExperiment(
		{
			// Every round's output: the value is the median of the samples, not the last round's.
			output: metricOutput,
			benchmarkPassed,
			exitCode: runExit.exitCode,
			timedOut: runExit.timedOut,
			checksPass,
			checksTimedOut,
			checksDuration,
			durationSeconds,
			samples,
		},
		session,
		{
			description: request.description,
			hypothesis: request.hypothesis,
			revisits_run: request.revisits_run,
			asi: request.asi,
			keep_on_tie: request.keep_on_tie,
		},
	);

	const runNumber = reconstructed.results.length + 1;

	let commit = "";
	// Read once per attempt, after git has done what it was going to do: the sha the log records is the commit the
	// attempt ends on, and on a keep that is the commit it just made.
	const headSha = async (options: { cwd: string; timeout: number }): Promise<string> => {
		try {
			const head = await git("git", ["rev-parse", "--short=7", "HEAD"], options);
			const text = head.code === 0 ? head.stdout.trim() : "";
			return text.length >= 7 ? text.slice(0, 7) : "";
		} catch {
			return "";
		}
	};

	let gitSummary = "";
	if (verdict.status === "keep") {
		const message = `${request.description}\n\nResult: ${JSON.stringify({
			status: verdict.status,
			[session.metricName || "metric"]: verdict.metric,
			...verdict.secondary,
		})}`;
		const options = { cwd: workDir, timeout: GIT_TIMEOUT_MS };
		const added = await git("git", ["add", "-A", "--", ".", ...SESSION_FILE_EXCLUDES], options);
		if (added.code !== 0)
			throw new ExperimentRefused(
				`git add failed, so this keep was not logged: ${added.stdout.trim().slice(0, 300)} Fix git and run the experiment again.`,
			);
		// Commit first: a staged change is the case that matters, and asking git to commit it answers both questions
		// in one spawn. Only when it refuses is there a question left — was that "nothing staged" or a real failure.
		const committed = await git("git", ["commit", "-m", message], options);
		if (committed.code === 0) {
			const first = committed.stdout.split("\n")[0] ?? "";
			gitSummary += `\n📝 Git: committed — ${first}`;
			// git prints the new commit's abbreviated sha in its first line ("[branch sha] subject"), so the sha the
			// log records comes from there instead of from a second spawn; a line it cannot read falls back to one.
			const shown = /^\[[^\]]*?\s([0-9a-f]{7,40})\]/.exec(first);
			commit = shown === null ? await headSha(options) : shown[1].slice(0, 7);
		} else {
			const quiet = await git("git", ["diff", "--cached", "--quiet"], options);
			if (quiet.code !== 0)
				throw new ExperimentRefused(
					`git commit failed, so this keep was not logged: ${committed.stdout.trim().slice(0, 300)} The change is staged; fix git and run the experiment again.`,
				);
			gitSummary += "\n📝 Git: nothing to commit (the code tree is clean)";
			commit = await headSha(options);
		}
		if (verdict.frontierBranch !== undefined) {
			const branch = await git("git", ["branch", "-f", verdict.frontierBranch, "HEAD"], options);
			if (branch.code === 0) gitSummary += `\n🌿 Frontier branch: ${verdict.frontierBranch}`;
			for (const dominated of verdict.dominatedRuns) {
				await git("git", ["branch", "-D", `autoresearch/frontier/run-${dominated}`], options);
			}
			if (verdict.dominatedRuns.length > 0)
				gitSummary += ` (pruned dominated: ${verdict.dominatedRuns.map((n) => `#${n}`).join(", ")})`;
		}
	} else {
		// The revert does not move HEAD, so the sha the check read before the benchmark is the one the log records.
		commit = gitCheck.head !== "" ? gitCheck.head : await headSha({ cwd: workDir, timeout: GIT_TIMEOUT_MS });
	}

	const results: ReconstructedRun[] = [
		...reconstructed.results,
		{
			run: runNumber,
			commit,
			metric: verdict.metric,
			metrics: verdict.secondary,
			status: verdict.status,
			description: request.description,
			timestamp: runEndedAt,
			segment: session.currentSegment,
			confidence: null,
		},
	];
	const confidence = computeConfidence(results, session.currentSegment, session.bestDirection);
	// The baseline's repeats are kept with the run: the baseline is the median of what they measured.
	const runAsi =
		baselineRun && baselineRepeats > 1 ? { ...(verdict.asi ?? {}), baseline_repeats: baselineRepeats } : verdict.asi;
	const entry = runEntry(
		runNumber,
		{
			metricName: session.metricName,
			metricUnit: session.metricUnit,
			direction: session.bestDirection,
			segment: session.currentSegment,
		},
		{
			commit,
			metric: verdict.metric,
			metrics: verdict.secondary,
			status: verdict.status,
			description: request.description,
			timestamp: runEndedAt,
			confidence,
			asi: runAsi,
			timing: runTiming,
		},
	);
	const logFile = `${workDir}/${LOG_FILE}`;
	await machine.appendText(logFile, `${JSON.stringify(entry)}\n`);

	const runLog = `${workDir}/${RUN_LOG_DIR}/run-${runNumber}.log`;
	await machine.writeText(runLog, output);

	if (verdict.status !== "keep") {
		gitSummary += await restoreLastKeptCode(git, workDir, runNumber, verdict.status, {
			clean: false,
			repoChecked: true,
			...(gitCheck.tree === "" ? {} : { headTree: gitCheck.tree }),
		});
	}

	const baseline = findBaselineMetric(results, session.currentSegment);
	const segmentCount = currentResults(results, session.currentSegment).length;
	const tail = truncateTail(output, { maxLines: EXPERIMENT_MAX_LINES, maxBytes: EXPERIMENT_MAX_BYTES });
	const badge =
		verdict.status === "keep"
			? "✅ KEEP"
			: verdict.status === "discard"
				? "– DISCARD"
				: verdict.status === "checks_failed"
					? "⚠️ CHECKS FAILED"
					: "💥 CRASH";
	const lines = [`${badge} #${runNumber}: ${request.description}`];
	if (runExit.timedOut) lines.push(`⏰ TIMEOUT after ${formatDuration(durationSeconds)}`);
	else if (!benchmarkPassed)
		lines.push(`💥 Benchmark failed (exit ${runExit.exitCode}) in ${formatDuration(durationSeconds)}`);
	else if (checksTimedOut) lines.push(`⏰ Checks timeout after ${formatDuration(checksDuration)}`);
	else if (checksPass === false) lines.push(`💥 Checks failed in ${formatDuration(checksDuration)}`);
	else if (verdict.status === "discard" && verdict.discardReason !== undefined)
		lines.push(`Discard reason: ${verdict.discardReason}`);
	// How far this run's own samples reached, when the benchmark printed the metric more than once: a gain inside
	// the spread is noise, and the verdict says so.
	const spread = spreadOf(samples.get(session.metricName));
	const spreadText =
		spread === undefined
			? ""
			: ` (median of ${spread.samples} samples, spread ${formatNum(spread.min, session.metricUnit)}–${formatNum(spread.max, session.metricUnit)})`;
	if (baseline !== null) {
		let line = `Baseline ${session.metricName}: ${formatNum(baseline, session.metricUnit)}`;
		if (segmentCount > 1 && verdict.metric > 0 && verdict.status !== "crash") {
			line += ` | this: ${formatNum(verdict.metric, session.metricUnit)}${spreadText}`;
		} else if (verdict.status === "keep" && verdict.metric > 0) {
			line += ` (new baseline)${spreadText}`;
		}
		lines.push(line);
	} else if (spreadText !== "") {
		lines.push(`Spread ${session.metricName}: ${spreadText.trim().slice(1, -1)}`);
	}
	if (baselineRun && baselineRepeats > 1)
		lines.push(`🔁 The baseline benchmark ran ${baselineRepeats} times; its value is the median of those samples.`);
	if (verdict.note !== undefined) lines.push(verdict.note);
	lines.push(`⏱ ${timingSummary(runTiming)}`);
	if (confidence !== null) lines.push(`Confidence: ${confidence.toFixed(1)}`);
	if (gitSummary !== "") lines.push(gitSummary.trim());
	if (checksPass === false && checksOutput !== "")
		lines.push(
			`Checks output (last ${CHECKS_MAX_LINES} lines):\n${checksOutput.split("\n").slice(-CHECKS_MAX_LINES).join("\n")}`,
		);

	const tips = selectExperimentTips({
		status: verdict.status,
		segmentCount,
		durationSeconds,
		timeGoalSeconds: config.experimentTimeGoalSeconds,
		consecutiveNonKeep: trailingNonKeep(results, session.currentSegment),
		consecutiveCrashes: trailingCrashes(results, session.currentSegment),
		hasCustomTimingSpans: runTiming.spans.some((span) => span.source === "custom"),
		hasIdeas: await machine.exists(`${workDir}/${AUTO_DIR}/ideas.md`),
		hasPriorDiscards: results.some((run) => run.segment === session.currentSegment && run.status === "discard"),
		limitReached: limit !== null && segmentCount >= limit,
		longestPole:
			runTiming.longest === undefined
				? undefined
				: `${runTiming.longest.name} ${formatDuration(runTiming.longest.seconds)}`,
		fullOutputPath: runLog,
		missingParams: missingParams(request),
	});
	if (tips.length > 0) lines.push("", ...tips);
	lines.push(`\n${tail.content}`, `[Full output: ${runLog}]`);

	// The segment reached its limit: the loop stops itself, as upstream's does, and stays stopped until the agent
	// starts a new segment with autoresearch_experiment_set.
	const limitReached = limit !== null && segmentCount >= limit;
	const nextMode: Mode = limitReached ? "paused" : mode;
	if (limitReached)
		lines.push(
			`\n🛑 Maximum experiments reached (${limit}): the loop is paused. Call autoresearch_experiment_set to start a new segment.`,
		);

	return {
		run: runNumber,
		status: verdict.status,
		metric: verdict.metric,
		summary: lines.join("\n").slice(0, 4000),
		output: tail.content.slice(0, EXPERIMENT_MAX_BYTES),
		...(gitSummary === "" ? {} : { git: gitSummary.trim().slice(0, 500) }),
		mode: nextMode,
	};
}

/**
 * Why a keep cannot be committed in `workDir`: no git repository there, or no author identity to sign the commit with.
 * `undefined` when git can commit. Checked before the benchmark runs, so a run whose keep could not be committed is
 * never started, and a commit that fails is never logged as a keep.
 */
async function gitCommitProblem(git: Exec, workDir: string): Promise<{ problem?: string; head: string; tree: string }> {
	const options = { cwd: workDir, timeout: GIT_TIMEOUT_MS };
	// One spawn answers "is this a repository", "which commit is HEAD on" and "which tree is that": rev-parse prints
	// the git dir, HEAD's sha and HEAD's tree. An unborn HEAD fails the whole probe, so that case asks again.
	const probe = await git("git", ["rev-parse", "--git-dir", "HEAD", "HEAD^{tree}"], options);
	if (probe.code !== 0) {
		const repo = await git("git", ["rev-parse", "--git-dir"], options);
		if (repo.code !== 0)
			return {
				head: "",
				tree: "",
				problem:
					"this folder is not a git repository: a keep is a commit, so work in a git repository (or git init it)",
			};
	}
	const lines = probe.stdout.split("\n");
	const head = probe.code === 0 ? (lines[1] ?? "").trim() : "";
	const tree = probe.code === 0 ? (lines[2] ?? "").trim() : "";
	// One `git config --get-regexp` answers both keys: the same sources, the same last value, one spawn.
	const read = await git("git", ["config", "--get-regexp", "^user\\.(name|email)$"], options);
	const found = new Map<string, string>();
	for (const line of read.stdout.split("\n")) {
		const space = line.indexOf(" ");
		const key = (space === -1 ? line : line.slice(0, space)).trim();
		if (key === "user.name" || key === "user.email") found.set(key, space === -1 ? "" : line.slice(space + 1).trim());
	}
	const missing = ["user.name", "user.email"].filter((key) => (found.get(key) ?? "") === "");
	if (missing.length > 0) {
		const set = missing.map((key) => `git config ${key} "<yours>"`).join(" and ");
		return {
			head: "",
			tree: "",
			problem: `git has no ${missing.join(" or ")} to author the keep's commit: set ${set} in this repository`,
		};
	}
	return { head: head.length >= 7 ? head.slice(0, 7) : "", tree };
}

function trailingNonKeep(results: readonly ReconstructedRun[], segment: number): number {
	let count = 0;
	for (let i = results.length - 1; i >= 0; i--) {
		const run = results[i];
		if (run.segment !== segment) break;
		if (run.status === "keep") break;
		count++;
	}
	return count;
}

function trailingCrashes(results: readonly ReconstructedRun[], segment: number): number {
	let count = 0;
	for (let i = results.length - 1; i >= 0; i--) {
		const run = results[i];
		if (run.segment !== segment) break;
		if (run.status === "crash" || run.status === "checks_failed") {
			count++;
			continue;
		}
		break;
	}
	return count;
}

function missingParams(request: ExperimentRequest): string[] {
	const missing: string[] = [];
	if (request.hypothesis === undefined) missing.push("hypothesis");
	if (request.asi === undefined) missing.push("asi");
	return missing;
}

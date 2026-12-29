// The session worker's AutoResearch tools: configure the metric, run one measured attempt, and read the state. The
// benchmark and git run on This device through Pi Roam's environment for the session's folder; nothing is installed,
// applied, or started in the background.
import { type Context, contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord, defineExtension } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	getThingWith,
	HarnessPlugins,
	HeldThings,
	SessionHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	AutoResearchSessionKind,
	ExperimentAnswer,
	ExperimentInput,
	ExperimentSetInput,
	type SessionConfig,
	type SessionConfigChange,
	SessionParameter,
	StatusAnswer,
} from "./contract.ts";
import { autoresearchPlugin } from "./plugin.ts";
import { ExperimentRefused, type MachineRunner, runExperiment } from "./runner.ts";

/** Strict JSON has no `undefined` object values: only the fields that were given. */
function present<T extends object>(value: T): T {
	return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T;
}

/** A plain copy of a value read from a Chord overlay, so it can be used outside the read that took it. */
function plain<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

/** The settings change of an `autoresearch_experiment_set` call, without the session it names. */
function changeOf(input: ExperimentSetInput): SessionConfigChange {
	return {
		name: input.name,
		metricName: input.metricName,
		metricUnit: input.metricUnit,
		direction: input.direction,
		objectives: input.objectives,
		selectionStrategy: input.selectionStrategy,
		maxRegressionPercent: input.maxRegressionPercent,
		maxIterations: input.maxIterations,
		experimentTimeGoalSeconds: input.experimentTimeGoalSeconds,
	};
}

const SESSION_PARAMETER =
	"an AutoResearch session thing (its id comes from the thing list, or from the person who made it)";

const INSTRUCTIONS = [
	"AutoResearch runs one measured benchmark attempt at a time against a folder on This device.",
	"Call autoresearch_experiment_set first: it sets the primary metric, the objectives and the limits, and turns the loop on.",
	"Then call autoresearch_experiment once per attempt with what it changes and its hypothesis. The benchmark is .auto/measure.sh,",
	"whose output must contain a METRIC line for each required metric; .auto/checks.sh, when present, runs after a passing benchmark.",
	"A keep is committed to git; a non-keep is saved under refs/autoresearch/attempts/<run> and the code is put back on the last kept commit.",
	"autoresearch_status reads the session's settings, its mode and its read-only projection of .auto/log.jsonl.",
	"Do not overfit to the benchmark: prefer general improvements, and record what you learn in the hypothesis and asi.",
].join(" ");

export default defineFacet((host) => {
	contribute(host, autoresearchPlugin.id("agent"), (self) => {
		const harness = self.registry(SessionHarness);
		const held = self.registry(HeldThings);

		/** The session's machine environment, refused when the session does not work on This device. */
		const machineFor = async (
			conversationId: Parameters<typeof conversationKey>[0],
			context: Context,
		): Promise<MachineRunner> => {
			const open = harness.value;
			if (open === undefined) throw new Error("session harness is not ready");
			const location = await open.location(conversationKey(conversationId), context);
			if (location === undefined) throw new Error("the conversation has no machine location");
			const holding = held.value;
			const onThisDevice =
				holding !== undefined &&
				holding !== null &&
				[...holding.things.values()].some((things) =>
					things.some(
						(machine) =>
							machine.kind === ThisDevice.name &&
							machine.thing === location.machine &&
							machine.granted.has("work"),
					),
				);
			if (!onThisDevice) throw new Error("AutoResearch runs only on This device");
			const env = await open.env(location, context);
			if (env === undefined) throw new Error("This device is not available to the agents");
			const ok = <T>(result: { ok: true; value: T } | { ok: false; error: Error }): T => {
				if (!result.ok) throw new Error(`autoresearch: ${result.error.message}`);
				return result.value;
			};
			const withFolder = async (path: string): Promise<void> => {
				const folder = path.slice(0, path.lastIndexOf("/"));
				if (folder === "") return;
				ok(await env.exec(["mkdir", "-p", folder], { timeout: 10_000 }, context));
			};
			return {
				exec: async (argv, options) => {
					const result = await env.exec(
						[...argv],
						{
							cwd: options.cwd,
							timeout: options.timeoutMs,
							onOutput: (text) => options.onOutput(text),
						},
						context,
					);
					if (result.ok) return { exitCode: result.value.exitCode, timedOut: false };
					if (result.error.code === "timeout") return { exitCode: 124, timedOut: true };
					throw new Error(`autoresearch: ${result.error.message}`);
				},
				readText: async (path) => {
					const result = await env.readTextFile(path, context);
					if (result.ok) return result.value;
					if (result.error.code === "not_found") return undefined;
					throw new Error(`autoresearch: ${result.error.message}`);
				},
				exists: async (path) => (await env.fileInfo(path, context)).ok,
				appendText: async (path, text) => {
					await withFolder(path);
					ok(await env.appendFile(path, text, context));
				},
				writeText: async (path, text) => {
					await withFolder(path);
					ok(await env.writeFile(path, text, context));
				},
				now: () => Date.now(),
			};
		};

		self.contribute(HarnessPlugins, [
			defineExtension({
				name: autoresearchPlugin.id("agent"),
				namespace: {
					name: "autoresearch",
					description: "AutoResearch: measured benchmark attempts, keep/discard decisions, and a session log.",
					instructions: INSTRUCTIONS,
				},
				tools: [
					defineTool({
						name: "autoresearch_experiment_set",
						description:
							`Sets the metric, objectives, selection strategy and limits of ${SESSION_PARAMETER}, and turns the loop on. ` +
							"Two or more objectives switch to multi-objective mode (geomean knee by default, or pareto for the full frontier). " +
							"Answers the session's settings, mode and projection.",
						parameters: ExperimentSetInput,
						structuredOutputSchema: StatusAnswer,
						execute: async (input, _api, context) =>
							answered(
								await chord(async (ctx) => {
									const run = await getThingWith(AutoResearchSessionKind, input.session, "run", ctx);
									const config = await run.configure(present(changeOf(input)), ctx);
									const projection = await run.refresh({}, ctx);
									return { config, mode: run.mode.value, projection };
								}, context),
							),
					}),
					defineTool({
						name: "autoresearch_experiment",
						description:
							`Runs one measured attempt for ${SESSION_PARAMETER}: the benchmark (.auto/measure.sh by default) and then ` +
							".auto/checks.sh when present, parses its METRIC and TIMING lines, decides keep, discard, crash or checks_failed, " +
							"commits the code on a keep, and saves and reverts a non-keep under refs/autoresearch/attempts/<run>. " +
							"Answers the logged run and the bounded tail of the output, or why nothing was logged.",
						parameters: ExperimentInput,
						structuredOutputSchema: ExperimentAnswer,
						execute: async (input, api, context) => {
							const state = await chord(async (ctx) => {
								const read = await getThingWith(AutoResearchSessionKind, input.session, "run", ctx);
								return { config: plain<SessionConfig>(read.config.value), mode: read.mode.value };
							}, context);
							if (state.mode === "off")
								return {
									...answered({
										error: "this session is off: call autoresearch_experiment_set before running an experiment",
									}),
									isError: true as const,
								};
							const machine = await machineFor(api.conversationId, context);
							try {
								const result = await runExperiment(machine, state.config, state.mode, {
									description: input.description,
									hypothesis: input.hypothesis,
									command: input.command,
									timeoutSeconds: input.timeoutSeconds,
									keep_on_tie: input.keep_on_tie,
									revisits_run: input.revisits_run,
									asi: input.asi,
								});
								await chord(async (ctx) => {
									const read = await getThingWith(AutoResearchSessionKind, input.session, "run", ctx);
									await read.refresh({}, ctx);
								}, context);
								return answered({
									run: result.run,
									status: result.status,
									metric: result.metric,
									summary: result.summary,
									output: result.output,
									...(result.git === undefined ? {} : { git: result.git }),
									mode: result.mode,
								});
							} catch (error) {
								if (error instanceof ExperimentRefused)
									return { ...answered({ error: error.message.slice(0, 2000) }), isError: true as const };
								throw error;
							}
						},
					}),
					defineTool({
						name: "autoresearch_status",
						description:
							`Reads the settings, mode and read-only projection of ${SESSION_PARAMETER}: the primary metric, baseline, ` +
							"best result, counts and the most recent runs of .auto/log.jsonl. Nothing is run or changed.",
						parameters: SessionParameter,
						structuredOutputSchema: StatusAnswer,
						execute: async (input, _api, context) =>
							answered(
								await chord(async (ctx) => {
									const read = await getThingWith(AutoResearchSessionKind, input.session, "read", ctx);
									return {
										config: read.config.value,
										mode: read.mode.value,
										projection: await read.refresh({}, ctx),
									};
								}, context),
							),
					}),
				],
			}),
		]);
	});
});

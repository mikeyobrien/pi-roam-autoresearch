// The session worker's AutoResearch tools: configure the metric, run one measured attempt, and read the state. The
// benchmark and git run on This device through Pi Roam's environment for the session's folder; nothing is installed,
// applied, or started in the background.
import {
	agentTool,
	type Context,
	type Ctx,
	contribute,
	defineFacet,
	type PiRoamPrincipal,
	type Reference,
	ThingsList,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord, defineExtension, section } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	getThingWith,
	HarnessPlugins,
	HeldThings,
	MAKER_NOTE,
	makeAsAgents,
	SessionHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	AutoResearchDefaultsKind,
	AutoResearchSessionKind,
	DefaultsSetAnswer as DefaultsSetAnswerSchema,
	type DefaultsThingId,
	ExperimentAnswer,
	ExperimentInput,
	ExperimentSetInput,
	type FolderDefaults,
	FolderDefaults as FolderDefaultsSchema,
	PlanAnswer as PlanAnswerSchema,
	PlanInput,
	type SessionConfig,
	type SessionConfigChange,
	SessionParameter,
	SessionStartAnswer as SessionStartAnswerSchema,
	SessionStartInput,
	type SessionThingId,
	StatusAnswer,
} from "./contract.ts";
import { reconstructJsonlState } from "./engine/jsonl.ts";
import {
	CHECKS_FILE,
	MEASURE_FILE,
	missingFields,
	type PlanFields,
	PROMPT_FILE,
	planPromptText,
	renderPlan,
	triedList,
	withTried,
} from "./plan.ts";
import { autoresearchPlugin } from "./plugin.ts";
import { ExperimentRefused, LOG_FILE, type MachineRunner, runExperiment } from "./runner.ts";

/** Strict JSON has no `undefined` object values: only the fields that were given. */
function present<T extends object>(value: T): T {
	return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T;
}

/** A plain copy of a value read from a Chord overlay, so it can be used outside the read that took it. */
function plain<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

/** The settings change of a start: what it gives, and from the folder's defaults what it leaves out. */
function fillFromDefaults(
	input: SessionStartInput,
	saved: FolderDefaults | undefined,
	folder: string,
): SessionConfigChange {
	const pick = <T>(given: T | undefined, fallback: T | undefined): T | undefined =>
		given === undefined ? fallback : given;
	return present({
		...changeOf(input),
		workDir: folder,
		name: pick(input.name, saved?.name),
		metricName: pick(input.metricName, saved?.metricName),
		metricUnit: pick(input.metricUnit, saved?.metricUnit),
		direction: pick(input.direction, saved?.direction),
		objectives: pick(input.objectives, saved?.objectives),
		selectionStrategy: pick(input.selectionStrategy, saved?.selectionStrategy),
		maxRegressionPercent: pick(input.maxRegressionPercent, saved?.maxRegressionPercent),
		maxIterations: pick(input.maxIterations, saved?.maxIterations),
		experimentTimeGoalSeconds: pick(input.experimentTimeGoalSeconds, saved?.experimentTimeGoalSeconds),
	});
}

/** The settings change of a start or a set call, without the session it names and without any folder. */
function changeOf(input: Omit<ExperimentSetInput, "session"> | SessionStartInput): SessionConfigChange {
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
	"an AutoResearch session thing (its id comes from autoresearch_session_start, from the thing list, or from the person who made it)";

/** The things tool that shows a thing to the person, which start's answer names. */
const OPEN = agentTool(Workspace.name, "open");

const INSTRUCTIONS = [
	"AutoResearch runs one measured benchmark attempt at a time against a folder on This device.",
	"A person asks you to start AutoResearch: nothing is set up by hand, and you never ask them to make a thing or pick a folder.",
	"Call autoresearch_session_start first: it makes this session's AutoResearch session thing for the folder (or reuses the one",
	"that already works in that folder; another folder gets its own thing), points it at the session's own folder unless you pass",
	"folder, sets the primary metric, the objectives and the limits, and turns the loop on. A session thing here that has no",
	"folder yet (one a person made) is adopted: the id it answers is that thing, so always use the id it answers.",
	"Start with what you are given: the person's words, and the folder's defaults when it has them. If the objective or the",
	"metric is still missing, start anyway — the answer names what is missing — and ask the person for it: one or two",
	"targeted questions at a time, with a suggestion from the folder's code and benchmark, never a form for them to fill",
	"alone. Then call autoresearch_session_start again with their answers, and carry on.",
	`Then show that thing to the person with ${OPEN}, and tell them what it is measuring and where.`,
	"Before the first experiment, call autoresearch_plan: it writes the session's plan (.auto/prompt.md: objective, metrics,",
	"how to run, files in scope, off limits, constraints, and the secondary metrics you name) and, when you give them, the",
	"benchmark (.auto/measure.sh) and its correctness gate (.auto/checks.sh). Files that are already there are kept as they",
	"are unless you pass replace. Read the plan at the start of every session and after compaction: it is put in your",
	"context from .auto/prompt.md.",
	"Take the baseline before changing anything: the first attempt must change no code, so its measurement is the baseline",
	"every later attempt is measured against. The baseline benchmark runs again until it has several samples (3) and its",
	"value is the median of them, so one slow round on a loaded machine cannot poison it. Then change one thing per attempt.",
	"Then call autoresearch_experiment once per attempt with what it changes and its hypothesis. The benchmark is .auto/measure.sh,",
	"whose output must contain a METRIC line for each required metric; .auto/checks.sh, when present, runs after a passing benchmark.",
	"A keep is committed to git; a non-keep is saved under refs/autoresearch/attempts/<run> and the code is put back on the last kept commit.",
	"A benchmark that prints the same METRIC more than once reports the median of its samples as the value and the spread",
	"beside it; a gain inside that spread, or inside the median spread of the segment's recent runs, is discarded as noise.",
	"Reaching maxIterations pauses the loop until you start a new segment.",
	"autoresearch_status reads the session's settings, its mode and its read-only projection of .auto/log.jsonl.",
	"Do not overfit to the benchmark: prefer general improvements, and record what you learn in the hypothesis and asi.",
].join(" ");

/**
 * The AutoResearch session thing already in effect in this session, or `undefined` when it has none: the last row of
 * the session's things list of this kind that is not hidden there. One look, then let go.
 */
/** One session thing in scope: its id, and whether it lives in this session (`here`) or above it. */
type SessionCandidate = { id: SessionThingId; here: boolean };

async function sessionsInEffect(
	here: Reference<typeof Workspace>,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<SessionCandidate[]> {
	const at = here.info.value.workspace;
	const things = await ctx.get(ThingsList, { workspace: at, kind: AutoResearchSessionKind.name, from: "" });
	const listed = await things.list.watch(ctx);
	const candidates = listed.value.rows
		.filter((row) => !row.hidden)
		.map((row) => ({ id: row.thing as SessionThingId, here: row.from === null }));
	await listed.stop();
	return candidates;
}

/** The defaults saved for `folder` by a defaults thing in scope, or `undefined` when none is saved for it. */
async function defaultsForFolder(
	here: Reference<typeof Workspace>,
	folder: string,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<FolderDefaults | undefined> {
	const at = here.info.value.workspace;
	const things = await ctx.get(ThingsList, { workspace: at, kind: AutoResearchDefaultsKind.name, from: "" });
	const listed = await things.list.watch(ctx);
	const rows = listed.value.rows.filter((row) => !row.hidden);
	await listed.stop();
	for (const row of rows) {
		const read = await getThingWith(AutoResearchDefaultsKind, row.thing as DefaultsThingId, "read", ctx);
		const saved = plain<FolderDefaults>(read.defaults.value);
		if (saved.folder === folder) return saved;
	}
	return undefined;
}

/**
 * The session thing `autoresearch_session_start` uses for `folder`, in this order:
 *
 * 1. one here that already works in `folder` — reused;
 * 2. one here that was never given a folder (a thing a person made, with the default settings) — adopted, so the
 *    thing the person is looking at becomes the session the agent works in instead of an empty one beside it;
 * 3. one from above that works in `folder` — reused;
 * 4. `undefined`, and the caller makes a new thing here.
 *
 * A session thing that holds another folder is never re-pointed: a different folder gets a thing of its own.
 */
async function sessionForFolder(
	here: Reference<typeof Workspace>,
	folder: string,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<SessionThingId | undefined> {
	let adopt: SessionThingId | undefined;
	let above: SessionThingId | undefined;
	for (const candidate of await sessionsInEffect(here, ctx)) {
		const read = await getThingWith(AutoResearchSessionKind, candidate.id, "read", ctx);
		const workDir = plain<SessionConfig>(read.config.value).workDir;
		if (workDir === folder) {
			if (candidate.here) return candidate.id;
			above ??= candidate.id;
			continue;
		}
		// Rows come nearest last, so the last empty thing here is the newest one: that is the one to adopt.
		if (candidate.here && workDir === undefined) adopt = candidate.id;
	}
	return adopt ?? above;
}

export default defineFacet((host) => {
	contribute(host, autoresearchPlugin.id("agent"), (self) => {
		const harness = self.registry(SessionHarness);
		const held = self.registry(HeldThings);

		/** The folder this conversation works in on This device, or `undefined` when it works nowhere. */
		const folderOf = async (
			conversationId: Parameters<typeof conversationKey>[0],
			context: Context,
		): Promise<string | undefined> => {
			const open = harness.value;
			if (open === undefined) throw new Error("session harness is not ready");
			const location = await open.location(conversationKey(conversationId), context);
			return location === undefined || location.folder === "" ? undefined : location.folder;
		};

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
						name: "autoresearch_session_start",
						description:
							"Starts AutoResearch in this session, with nothing set up by hand: it makes this session's AutoResearch " +
							"session thing for that folder (reusing the one that already works in it, making one for another folder), " +
							"points it at the session's own folder unless folder names another on This device, sets what is given and " +
							"the folder's defaults, and turns the loop on. Answers the session thing, the folder, the settings, the " +
							"mode, the projection, what is still missing (objective, metric) and what to ask the person. Show it to the " +
							"person with " +
							`${OPEN}. ` +
							MAKER_NOTE,
						parameters: SessionStartInput,
						structuredOutputSchema: SessionStartAnswerSchema,
						execute: async (input, api, context) => {
							const folder = input.folder ?? (await folderOf(api.conversationId, context));
							if (folder === undefined)
								return {
									...answered({
										error: "this session works in no folder: name one with folder, an absolute path on This device holding the git repository and .auto/",
									}),
									isError: true as const,
								};
							return answered(
								await chord(async (ctx) => {
									const holding = held.value;
									if (holding === undefined || holding === null)
										throw new Error("the session's things are not ready");
									// What the call leaves out comes from the folder's defaults; what it gives always wins.
									const saved = await defaultsForFolder(holding.here, folder, ctx);
									const change: SessionConfigChange = fillFromDefaults(input, saved, folder);
									// Reuse only the session thing that works in this folder; another folder gets its own,
									// so a session's log is never re-pointed at a folder it did not measure. A start with no
									// objective or metric yet still starts: the agent asks the person for them.
									const session =
										(await sessionForFolder(holding.here, folder, ctx)) ??
										(await makeAsAgents(
											holding.here,
											undefined,
											AutoResearchSessionKind,
											{ name: change.name ?? folder, input: change },
											ctx,
										));
									const read = await getThingWith(AutoResearchSessionKind, session, "run", ctx);
									const config = await read.configure(change, ctx);
									const projection = await read.refresh({}, ctx);
									const missing = missingFields(config);
									const ask =
										missing.length === 0
											? undefined
											: `Ask the person for what is missing (${missing.join(", ")}) — one or two questions at a time, with a suggestion from the folder's code and benchmark — then call autoresearch_session_start again with their answers, write the plan with autoresearch_plan, and run the attempts with autoresearch_experiment.`;
									return {
										session,
										folder,
										config,
										mode: read.mode.value,
										projection,
										missing,
										...(ask === undefined ? {} : { ask }),
									};
								}, context),
							);
						},
					}),
					defineTool({
						name: "autoresearch_plan",
						description:
							"The session's durable plan, before the first experiment: it writes .auto/prompt.md (objective, metrics, the " +
							"secondary metrics you name, how to run, files in scope, off limits, constraints) and, when you give them, the " +
							"benchmark (.auto/measure.sh) and its correctness gate (.auto/checks.sh) in the session's folder. A file that is " +
							"already there is kept as it is unless replace is true. The plan is put in your context from .auto/prompt.md, so " +
							"read it at the start of every session and after compaction. Answers what it wrote, what it kept, and whether a " +
							"harness is there.",
						parameters: PlanInput,
						structuredOutputSchema: PlanAnswerSchema,
						execute: async (input, api, context) => {
							const config = await chord(async (ctx) => {
								const read = await getThingWith(AutoResearchSessionKind, input.session, "run", ctx);
								return plain<SessionConfig>(read.config.value);
							}, context);
							const folder = config.workDir;
							if (folder === undefined)
								return {
									...answered({ error: "this session has no folder: call autoresearch_session_start first" }),
									isError: true as const,
								};
							const machine = await machineFor(api.conversationId, context);
							const replace = input.replace === true;
							const written: string[] = [];
							const kept: string[] = [];
							const fields: PlanFields = {
								objective: input.objective,
								filesInScope: input.filesInScope,
								offLimits: input.offLimits,
								constraints: input.constraints,
								secondaryMetrics: input.secondaryMetrics,
								tried: input.tried,
							};
							if ((await machine.exists(`${folder}/${PROMPT_FILE}`)) && !replace) kept.push(PROMPT_FILE);
							else {
								await machine.writeText(`${folder}/${PROMPT_FILE}`, renderPlan(config, fields));
								written.push(PROMPT_FILE);
							}
							const scripts: readonly (readonly [string, string | undefined])[] = [
								[MEASURE_FILE, input.measure],
								[CHECKS_FILE, input.checks],
							];
							for (const [file, text] of scripts) {
								const script = text?.trim() ?? "";
								const exists = await machine.exists(`${folder}/${file}`);
								if (script === "") {
									if (exists) kept.push(file);
									continue;
								}
								if (exists && !replace) {
									kept.push(file);
									continue;
								}
								await machine.writeText(`${folder}/${file}`, script.endsWith("\n") ? script : `${script}\n`);
								await machine.exec(["chmod", "+x", `${folder}/${file}`], {
									cwd: folder,
									timeoutMs: 10_000,
									onOutput: () => {},
								});
								written.push(file);
							}
							return answered({
								folder,
								written,
								kept,
								hasMeasure: await machine.exists(`${folder}/${MEASURE_FILE}`),
								hasChecks: await machine.exists(`${folder}/${CHECKS_FILE}`),
							});
						},
					}),
					defineTool({
						name: "autoresearch_defaults_set",
						description:
							"Saves the AutoResearch defaults for a folder on This device: the objective, metric, direction, " +
							"objectives, limits and secondary metrics a start in that folder uses for the fields it leaves out. Makes " +
							"the folder's defaults thing if it has none, or updates it. Answers the saved defaults.",
						parameters: FolderDefaultsSchema,
						structuredOutputSchema: DefaultsSetAnswerSchema,
						execute: async (input, _api, context) =>
							answered(
								await chord(async (ctx) => {
									const holding = held.value;
									if (holding === undefined || holding === null)
										throw new Error("the session's things are not ready");
									const at = holding.here.info.value.workspace;
									const things = await ctx.get(ThingsList, {
										workspace: at,
										kind: AutoResearchDefaultsKind.name,
										from: "",
									});
									const listed = await things.list.watch(ctx);
									const rows = listed.value.rows.filter((row) => !row.hidden);
									await listed.stop();
									for (const row of rows) {
										const read = await getThingWith(
											AutoResearchDefaultsKind,
											row.thing as DefaultsThingId,
											"read",
											ctx,
										);
										if (plain<FolderDefaults>(read.defaults.value).folder !== input.folder) continue;
										const edit = await getThingWith(
											AutoResearchDefaultsKind,
											row.thing as DefaultsThingId,
											"edit",
											ctx,
										);
										return await edit.set(input, ctx);
									}
									const made = await makeAsAgents(
										holding.here,
										undefined,
										AutoResearchDefaultsKind,
										{ name: input.folder, input },
										ctx,
									);
									const read = await getThingWith(AutoResearchDefaultsKind, made, "read", ctx);
									return plain<FolderDefaults>(read.defaults.value);
								}, context),
							),
					}),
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
									// The segment reached its limit: the loop stops itself, so the session's mode says paused
									// until the agent starts a new segment.
									if (result.mode === "paused" && read.mode.value === "on" && read.pause !== undefined)
										await read.pause({}, ctx);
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
				sections: [
					// The session's plan, read from the folder it lives in before every request: the agent has it at the start of
					// a session and again after compaction, and an edited plan reaches it on the next request.
					section("autoresearch", async (input, context) => {
						const folder = await chord(async (ctx) => {
							const holding = held.value;
							if (holding === undefined || holding === null) return undefined;
							const candidates = await sessionsInEffect(holding.here, ctx);
							if (candidates.length === 0) return undefined;
							// The session thing of the folder this request works in, else the newest one this session has.
							const open = harness.value;
							const where =
								open === undefined
									? undefined
									: await open.location(conversationKey(input.conversationId), context);
							let newest: string | undefined;
							for (const candidate of candidates) {
								const read = await getThingWith(AutoResearchSessionKind, candidate.id, "read", ctx);
								const workDir = plain<SessionConfig>(read.config.value).workDir;
								if (workDir === undefined) continue;
								newest = workDir;
								if (where !== undefined && where.folder === workDir) return workDir;
							}
							return newest;
						}, context);
						if (folder === undefined || input.env === undefined) return undefined;
						const read = await input.env.readTextFile(`${folder}/${PROMPT_FILE}`, context);
						if (!read.ok) return undefined;
						// What has been tried comes from the log, not from the file the plan was written with: the plan
						// the agent reads says what the runs did, newest last, and never says "Nothing yet" after runs.
						const log = await input.env.readTextFile(`${folder}/${LOG_FILE}`, context);
						const state = log.ok ? reconstructJsonlState(log.value) : undefined;
						const runs =
							state === undefined ? [] : state.results.filter((run) => run.segment === state.currentSegment);
						const tried = triedList(runs, state?.metricUnit ?? "");
						return planPromptText(folder, withTried(read.value, tried));
					}),
				],
			}),
		]);
	});
});

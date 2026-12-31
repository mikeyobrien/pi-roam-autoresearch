// The AutoResearch session thing on the server: its settings, its mode and its read-only projection. Nothing here
// starts a benchmark, commits code, or installs anything; the worker's tools do that, through the agent. A person's
// start from the page sets the folder, the objective and the metric here and answers the message for the chat.
import * as fs from "node:fs";
import { type Ctx, defineFacet, type PiRoamPrincipal, ThingsList, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	AutoResearchDefaultsKind,
	AutoResearchSessionKind,
	type FolderDefaults,
	FolderDefaults as FolderDefaultsSchema,
	type Mode,
	Mode as ModeSchema,
	type Projection,
	Projection as ProjectionSchema,
	type SessionConfig,
	type SessionConfigChange,
	SessionConfig as SessionConfigSchema,
} from "./contract.ts";
import { startPrompt } from "./plan.ts";
import { autoresearchPlugin } from "./plugin.ts";
import {
	appendConfigEntry,
	clearLog,
	DEFAULT_CONFIG,
	emptyProjection,
	normalizeConfig,
	readProjection,
	startsNewBaseline,
} from "./session-view.ts";

/** A folder's saved defaults from the defaults things in scope, or `undefined` when none is saved for it. */
async function defaultsFor(
	workspace: WorkspaceId,
	folder: string,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<FolderDefaults | undefined> {
	const things = await ctx.get(ThingsList, { workspace, kind: AutoResearchDefaultsKind.name, from: "" });
	const listed = await things.list.watch(ctx);
	const rows = listed.value.rows.filter((row) => !row.hidden);
	await listed.stop();
	for (const row of rows) {
		const at = row.from ?? workspace;
		const ref = await ctx.get(AutoResearchDefaultsKind.contract, { workspace: at, thing: row.thing });
		const saved = ref.defaults?.value as FolderDefaults | undefined;
		if (saved !== undefined && saved.folder === folder) return saved;
	}
	return undefined;
}

/** A plain copy of a value read from a Chord overlay, so it can be used outside the update that read it. */
function plain<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

/** The session's settings: the metric, objectives and limits. */
const ConfigValue = autoresearchPlugin.thingValue(AutoResearchSessionKind, "config", {
	version: 1,
	schema: SessionConfigSchema,
	empty: DEFAULT_CONFIG,
});

/** Whether the loop is off, paused or on. */
const ModeValue = autoresearchPlugin.thingValue(AutoResearchSessionKind, "mode", {
	version: 1,
	schema: ModeSchema,
	empty: "off",
});

/** A folder's saved defaults. */
const DefaultsValue = autoresearchPlugin.thingValue(AutoResearchDefaultsKind, "defaults", {
	version: 1,
	schema: FolderDefaultsSchema,
	empty: { folder: "/" },
});

/** The read-only projection of `.auto/log.jsonl`. */
const ProjectionValue = autoresearchPlugin.thingValue(AutoResearchSessionKind, "projection", {
	version: 1,
	schema: ProjectionSchema,
	empty: emptyProjection(DEFAULT_CONFIG, 0),
});

export default defineFacet((host) => {
	thingServer(host, AutoResearchSessionKind, {
		values: [ConfigValue, ModeValue, ProjectionValue],
		implement: ({ thing, workspace, self }) => {
			const config = ConfigValue.at(self, thing);
			const mode = ModeValue.at(self, thing);
			const projection = ProjectionValue.at(self, thing);
			/** The one path both a person's start and the agent's tools configure through: the same checks, the same log
			 * entry, the same mode change. */
			const apply = async (change: SessionConfigChange, ctx: Ctx<PiRoamPrincipal>): Promise<SessionConfig> => {
				const previous: SessionConfig = plain(config.value.value);
				let written: SessionConfig = previous;
				await config.update((current) => {
					written = normalizeConfig(plain(current), change);
					return written;
				}, ctx);
				if (written.workDir !== undefined) {
					const first = readProjection(previous).counts.total === 0;
					appendConfigEntry(written.workDir, written, first || startsNewBaseline(previous, written));
				}
				await projection.update(() => readProjection(written), ctx);
				// Setting the metric starts the session, as upstream's experiment_set does.
				if (mode.value.value === "off") await mode.update(() => "on", ctx);
				return written;
			};
			return {
				config: () => config.value,
				mode: () => mode.value,
				projection: () => projection.value,
				configure: (change, ctx) => apply(change, ctx),
				start: async (input, ctx) => {
					// The folder is on This device, as the server is: it must be there, a directory, before anything is
					// written or a prompt is sent.
					let isFolder = false;
					try {
						isFolder = fs.statSync(input.workDir).isDirectory();
					} catch {
						isFolder = false;
					}
					if (!isFolder) throw new Error(`autoresearch: ${input.workDir} is not a folder on this device`);
					// What the form leaves out comes from the folder's defaults; what it gives always wins.
					const saved = await defaultsFor(workspace, input.workDir, ctx);
					// What is not given is left for the agent to ask the person: the start still sets the folder and
					// turns the loop on, and the prompt it answers has blanks for the agent to fill in.
					const name = input.name ?? saved?.name;
					const metricName = input.metricName ?? saved?.metricName;
					const change: SessionConfigChange = {
						workDir: input.workDir,
						...(name === undefined ? {} : { name }),
						...(metricName === undefined ? {} : { metricName }),
						...((input.metricUnit ?? saved?.metricUnit) === undefined
							? {}
							: { metricUnit: input.metricUnit ?? saved?.metricUnit }),
						...((input.direction ?? saved?.direction) === undefined
							? {}
							: { direction: input.direction ?? saved?.direction }),
						...((input.maxIterations ?? saved?.maxIterations) === undefined
							? {}
							: { maxIterations: input.maxIterations ?? saved?.maxIterations }),
					};
					const written = await apply(change, ctx);
					const secondary = input.secondaryMetrics ?? saved?.secondaryMetrics;
					return { config: written, prompt: startPrompt(written, secondary) };
				},
				pause: async (_args, ctx) => {
					await mode.update(() => "paused", ctx);
					return "paused" as Mode;
				},
				resume: async (_args, ctx) => {
					if (config.value.value.workDir === undefined)
						throw new Error("autoresearch: set the session's folder before resuming");
					await mode.update(() => "on", ctx);
					return "on" as Mode;
				},
				clear: async (_args, ctx) => {
					const next = clearLog(config.value.value);
					await mode.update(() => next, ctx);
					await projection.update(() => readProjection(config.value.value), ctx);
					return next;
				},
				defaultsFor: async (args, ctx) => {
					const defaults = await defaultsFor(workspace, args.workDir, ctx);
					return defaults === undefined ? {} : { defaults };
				},
				refresh: async (_args, ctx) => {
					const next: Projection = readProjection(config.value.value);
					await projection.update(() => next, ctx);
					return next;
				},
			};
		},
		making: async ({ thing, input }, ctx) => {
			const config = normalizeConfig(DEFAULT_CONFIG, input);
			await ConfigValue.start(thing, config, ctx);
			await ModeValue.start(thing, "off", ctx);
			await ProjectionValue.start(thing, readProjection(config), ctx);
		},
	});

	thingServer(host, AutoResearchDefaultsKind, {
		values: [DefaultsValue],
		implement: ({ thing, self }) => {
			const defaults = DefaultsValue.at(self, thing);
			return {
				defaults: () => defaults.value,
				set: async (input, ctx) => {
					const checked = checkDefaults(input);
					let written: FolderDefaults = checked;
					await defaults.update(() => {
						written = checked;
						return written;
					}, ctx);
					return written;
				},
			};
		},
		making: async ({ thing, input }, ctx) => {
			await DefaultsValue.start(thing, checkDefaults(input), ctx);
		},
	});
});

/**
 * A folder's defaults as a thing of that kind holds them: the folder is a folder on This device, and the fields are
 * checked as a session's settings are (the same metric name, direction, objectives and limit rules).
 */
function checkDefaults(input: FolderDefaults): FolderDefaults {
	let isFolder = false;
	try {
		isFolder = fs.statSync(input.folder).isDirectory();
	} catch {
		isFolder = false;
	}
	if (!isFolder) throw new Error(`autoresearch: ${input.folder} is not a folder on this device`);
	const { folder, ...fields } = input;
	const given = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
	normalizeConfig({ ...DEFAULT_CONFIG, workDir: folder }, given);
	return input;
}

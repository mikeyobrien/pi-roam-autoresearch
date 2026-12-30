// The AutoResearch session thing on the server: its settings, its mode and its read-only projection. Nothing here
// starts a benchmark, commits code, or installs anything; the worker's tools do that, through the agent. A person's
// start from the page sets the folder, the objective and the metric here and answers the message for the chat.
import * as fs from "node:fs";
import { type Ctx, defineFacet, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	AutoResearchSessionKind,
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

/** The read-only projection of `.auto/log.jsonl`. */
const ProjectionValue = autoresearchPlugin.thingValue(AutoResearchSessionKind, "projection", {
	version: 1,
	schema: ProjectionSchema,
	empty: emptyProjection(DEFAULT_CONFIG, 0),
});

export default defineFacet((host) => {
	thingServer(host, AutoResearchSessionKind, {
		values: [ConfigValue, ModeValue, ProjectionValue],
		implement: ({ thing, self }) => {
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
					const change: SessionConfigChange = {
						workDir: input.workDir,
						name: input.name,
						metricName: input.metricName,
						...(input.metricUnit === undefined ? {} : { metricUnit: input.metricUnit }),
						...(input.direction === undefined ? {} : { direction: input.direction }),
						...(input.maxIterations === undefined ? {} : { maxIterations: input.maxIterations }),
					};
					const written = await apply(change, ctx);
					return { config: written, prompt: startPrompt(written, input.secondaryMetrics) };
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
});

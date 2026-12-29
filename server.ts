// The AutoResearch session thing on the server: its settings, its mode and its read-only projection. Nothing here
// starts a benchmark, commits code, or installs anything; the worker's tools do that, through the agent.
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	AutoResearchSessionKind,
	type Mode,
	Mode as ModeSchema,
	type Projection,
	Projection as ProjectionSchema,
	type SessionConfig,
	SessionConfig as SessionConfigSchema,
} from "./contract.ts";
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
			return {
				config: () => config.value,
				mode: () => mode.value,
				projection: () => projection.value,
				configure: async (change, ctx) => {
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

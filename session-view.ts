// The session's settings and its read-only projection: what the server stores, what the page shows and what the
// agent tools report. Everything here is derived from `.auto/log.jsonl` through the ported engine.
import * as fs from "node:fs";
import * as path from "node:path";
import { invalid } from "@earendil-works/pi-roam/v1";
import type {
	Mode,
	ObjectiveRow,
	ObjectiveSummary,
	Projection,
	RunRow,
	SessionConfig,
	SessionConfigChange,
} from "./contract.ts";
import { reconstructJsonlState } from "./engine/jsonl.ts";
import { sessionFilePath } from "./engine/paths.ts";
import { type ObjectiveSession, projectObjectives, projectState } from "./engine/projection.ts";

/** The settings a session starts with, before anything is set. */
export const DEFAULT_CONFIG: SessionConfig = {
	name: "AutoResearch",
	metricName: "metric",
	metricUnit: "",
	direction: "lower",
	objectives: [],
	selectionStrategy: "geomean",
};

function problem(message: string): Error {
	return invalid("args", `autoresearch: ${message}`);
}

/** Omits absent optional fields: strict JSON has no `undefined` object values. */
function present<T extends object>(value: T): T {
	return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T;
}

/** Fills omitted fields from the session's current settings and checks the result. */
export function normalizeConfig(current: SessionConfig, change: SessionConfigChange): SessionConfig {
	const next: SessionConfig = present({
		...current,
		...change,
		objectives: change.objectives ?? current.objectives,
	});
	if (next.workDir !== undefined && (!next.workDir.startsWith("/") || next.workDir.includes("\0")))
		throw problem("the folder must be an absolute path without a NUL character");
	if (next.metricName.length === 0) throw problem("the metric name must not be empty");
	if (next.objectives.length === 1) throw problem("two or more objectives are needed for multi-objective mode");
	const names = new Set<string>();
	for (const objective of next.objectives) {
		if (names.has(objective.name)) throw problem(`the objective ${objective.name} is given twice`);
		names.add(objective.name);
	}
	if (next.maxIterations !== undefined && next.maxIterations < 1) throw problem("maxIterations must be at least 1");
	return next;
}

/** The folder's log file, following the layout rules of the ported engine. */
export function logPath(workDir: string): string {
	return sessionFilePath(workDir, "log");
}

/**
 * Appends the session's settings to the log as upstream's config entry, so the log says which metric, objectives and
 * strategy were in force for the runs that follow. `resetBaseline` starts a new segment; a change that leaves the
 * metric definition alone does not.
 */
export function appendConfigEntry(workDir: string, config: SessionConfig, resetBaseline: boolean): void {
	const payload = present({
		name: config.name,
		metricName: config.metricName,
		metricUnit: config.metricUnit,
		bestDirection: config.direction,
		selectionStrategy: config.selectionStrategy,
		maxRegressionPercent: config.maxRegressionPercent ?? null,
		maxIterations: config.maxIterations ?? null,
		experimentTimeGoalSeconds: config.experimentTimeGoalSeconds,
		...(config.objectives.length >= 2 || !resetBaseline ? { objectives: config.objectives } : {}),
		...(resetBaseline ? {} : { resetBaseline: false }),
	});
	const file = logPath(workDir);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.appendFileSync(file, `${JSON.stringify({ type: "config", ...payload })}\n`);
}

/** Whether two settings define a different experiment: a new metric, unit, direction or objective set. */
export function startsNewBaseline(previous: SessionConfig, next: SessionConfig): boolean {
	if (previous.metricName !== next.metricName) return true;
	if (previous.metricUnit !== next.metricUnit) return true;
	if (previous.direction !== next.direction) return true;
	return JSON.stringify(previous.objectives) !== JSON.stringify(next.objectives);
}

/** An empty projection: what a session with no log yet reports. */
export function emptyProjection(config: SessionConfig, now: number, error?: string): Projection {
	return present({
		ready: false,
		...(error === undefined ? {} : { error }),
		...(config.name === "" ? {} : { name: config.name }),
		primaryName: config.metricName,
		primaryUnit: config.metricUnit,
		direction: config.direction,
		currentSegment: 0,
		counts: { total: 0, keep: 0, discard: 0, crash: 0, checksFailed: 0 },
		runs: [],
		updatedAt: now,
	});
}

const RUNS_SHOWN = 40;

/**
 * Reads the session's log and answers the read-only projection the page and the tools share. A folder that is gone,
 * an unreadable log, or no folder at all is reported as `ready: false` with the reason, never as an empty session.
 */
export function readProjection(config: SessionConfig, now: number = Date.now()): Projection {
	if (config.workDir === undefined) return emptyProjection(config, now, "no folder is set for this session");
	const file = logPath(config.workDir);
	let text: string;
	try {
		text = fs.readFileSync(file, "utf8");
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT")
			return emptyProjection(config, now, `${config.workDir}/.auto/log.jsonl does not exist yet`);
		return emptyProjection(config, now, `the log could not be read: ${(error as Error).message}`);
	}

	const state = reconstructJsonlState(text);
	const view = projectState(state, { learnings: false });
	const runs: RunRow[] = view.runs.slice(-RUNS_SHOWN).map((run) =>
		present({
			run: run.run,
			status: run.status,
			metric: run.metric,
			commit: run.commit,
			description: run.description.slice(0, 500),
			timestamp: run.timestamp,
			segment: run.segment,
			ignored: run.ignored === true ? true : undefined,
		}),
	);

	const objectives = objectiveSummary(state, view.currentSegment, config);
	return present({
		ready: true,
		...(view.name === null ? {} : { name: view.name }),
		primaryName: view.primary.name,
		primaryUnit: view.primary.unit,
		direction: view.primary.direction,
		currentSegment: view.currentSegment,
		counts: {
			total: view.counts.total,
			keep: view.counts.keep,
			discard: view.counts.discard,
			crash: view.counts.crash,
			checksFailed: view.counts.checks_failed,
		},
		...(view.baseline === null ? {} : { baseline: { run: view.baseline.run, metric: view.baseline.metric } }),
		...(view.best === null
			? {}
			: {
					best: present({
						run: view.best.run,
						metric: view.best.metric,
						deltaPct: view.best.deltaPct ?? undefined,
						overallDeltaPct: view.best.overallDeltaPct ?? undefined,
					}),
				}),
		...(objectives === undefined ? {} : { objectives }),
		runs,
		updatedAt: now,
	});
}

function objectiveSummary(
	state: ReturnType<typeof reconstructJsonlState>,
	segment: number,
	config: SessionConfig,
): ObjectiveSummary | undefined {
	const objectives = state.objectives.length > 0 ? state.objectives : config.objectives;
	if (objectives.length < 2) return undefined;
	const session: ObjectiveSession = {
		results: state.results,
		currentSegment: segment,
		metricName: state.metricName,
		metricUnit: state.metricUnit,
		bestDirection: state.bestDirection,
		objectives,
		secondaryMetrics: state.secondaryMetrics,
		selectionStrategy: state.selectionStrategy ?? config.selectionStrategy,
		maxRegressionPercent: state.maxRegressionPercent ?? config.maxRegressionPercent ?? null,
	};
	const view = projectObjectives(session);
	if (view === null) return undefined;
	const rows: ObjectiveRow[] = view.objectives.map((row) =>
		present({
			name: row.name,
			unit: row.unit,
			direction: row.direction,
			weight: row.weight,
			baseline: row.baseline ?? undefined,
			value: row.value ?? undefined,
			deltaPct: row.deltaPct ?? undefined,
		}),
	);
	return present({
		strategy: view.strategy,
		baselineRun: view.baselineRun ?? undefined,
		kneeRun: view.kneeRun ?? undefined,
		kneeDeltaPct: view.kneeDeltaPct ?? undefined,
		frontierRuns: view.frontierRuns,
		objectives: rows,
	});
}

/**
 * Deletes the session log. Nothing else is touched: not git, not the prompt, not the measure script. Answers the mode
 * after the clear: paused, so a cleared session never restarts itself.
 */
export function clearLog(config: SessionConfig): Mode {
	if (config.workDir !== undefined) {
		const file = logPath(config.workDir);
		try {
			fs.truncateSync(file, 0);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT")
				throw problem(`the log could not be cleared: ${(error as Error).message}`);
		}
	}
	return "paused";
}

// The public AutoResearch contracts. Data only: every facet imports this file without pulling in server, worker or
// page code.
import {
	arr,
	bool,
	described,
	editor,
	type IdOf,
	int,
	map,
	method,
	num,
	obj,
	oneOf,
	opt,
	participant,
	str,
	union,
	unknown,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { autoresearchPlugin } from "./plugin.ts";

/** The direction a metric improves in. */
export const Direction = oneOf("lower", "higher");
export type Direction = "lower" | "higher";

/** How several objectives are combined: the weighted geo-mean knee, or the full Pareto frontier. */
export const Strategy = oneOf("geomean", "pareto");
export type Strategy = "geomean" | "pareto";

/** Whether the session's loop is off, paused, or on. */
export const Mode = oneOf("off", "paused", "on");
export type Mode = "off" | "paused" | "on";

/** What one run of the benchmark was recorded as. */
export const RunStatus = oneOf("keep", "discard", "crash", "checks_failed");
export type RunStatus = "keep" | "discard" | "crash" | "checks_failed";

/** A metric name: word characters, dots, µ or dashes, as the `METRIC` line contract allows. */
export const MetricName = str({ min: 1, max: 64, pattern: "^[\\w.µ-]+$" });

/** A metric unit, shown beside the value. */
export const MetricUnit = str({ max: 16 });

/** One objective of a multi-objective session. */
export const Objective = obj({
	name: MetricName,
	unit: opt(MetricUnit),
	direction: Direction,
	/** Relative weight in geo-mean mode (default 1). */
	weight: opt(num({ min: 0, max: 1000 })),
	/** Minimum relative improvement (%) before a keep counts, against noise. */
	minDeltaPercent: opt(num({ min: 0, max: 1000 })),
});
export type Objective = {
	name: string;
	unit?: string;
	direction: Direction;
	weight?: number;
	minDeltaPercent?: number;
};

/** A folder this device holds, where the session's `.auto/` files and git repository are. */
export const WorkDir = str({ min: 1, max: 4096, pattern: "^/[^\\u0000]*$" });

/** The saved settings of one research session. */
export const SessionConfig = obj({
	/** The folder on This device holding `.auto/` and the git repository. */
	workDir: opt(WorkDir),
	name: str({ min: 1, max: 120 }),
	metricName: MetricName,
	metricUnit: MetricUnit,
	direction: Direction,
	objectives: arr(Objective, { max: 8 }),
	selectionStrategy: Strategy,
	/** A regression floor (%), or absent for none. */
	maxRegressionPercent: opt(num({ min: 0, max: 1000 })),
	/** Experiments before the loop stops itself, or absent for no limit. */
	maxIterations: opt(int({ min: 1, max: 100000 })),
	/** The time a single benchmark is expected to take. */
	experimentTimeGoalSeconds: opt(int({ min: 1, max: 86400 })),
});
export type SessionConfig = {
	workDir?: string;
	name: string;
	metricName: string;
	metricUnit: string;
	direction: Direction;
	objectives: Objective[];
	selectionStrategy: Strategy;
	maxRegressionPercent?: number;
	maxIterations?: number;
	experimentTimeGoalSeconds?: number;
};

/** A settings change: each field given replaces its own, the others stay. */
export const SessionConfigChange = obj({
	workDir: opt(WorkDir),
	name: opt(str({ min: 1, max: 120 })),
	metricName: opt(MetricName),
	metricUnit: opt(MetricUnit),
	direction: opt(Direction),
	objectives: opt(arr(Objective, { max: 8 })),
	selectionStrategy: opt(Strategy),
	maxRegressionPercent: opt(num({ min: 0, max: 1000 })),
	maxIterations: opt(int({ min: 1, max: 100000 })),
	experimentTimeGoalSeconds: opt(int({ min: 1, max: 86400 })),
});
export type SessionConfigChange = Partial<SessionConfig>;

/** How many runs of the current segment ended each way. */
export const Counts = obj({
	total: int({ min: 0 }),
	keep: int({ min: 0 }),
	discard: int({ min: 0 }),
	crash: int({ min: 0 }),
	checksFailed: int({ min: 0 }),
});

/** One logged run, as the dashboard lists it. */
export const RunRow = obj({
	run: int({ min: 0 }),
	status: RunStatus,
	metric: num(),
	commit: str({ max: 40 }),
	description: str({ max: 500 }),
	timestamp: int({ min: 0 }),
	segment: int({ min: 0 }),
	ignored: opt(bool()),
});
export type RunRow = {
	run: number;
	status: RunStatus;
	metric: number;
	commit: string;
	description: string;
	timestamp: number;
	segment: number;
	ignored?: boolean;
};

/** One objective's value at the knee run against the baseline. */
export const ObjectiveRow = obj({
	name: str({ max: 64 }),
	unit: str({ max: 16 }),
	direction: Direction,
	weight: num({ min: 0 }),
	baseline: opt(num()),
	value: opt(num()),
	deltaPct: opt(num()),
});
export type ObjectiveRow = {
	name: string;
	unit: string;
	direction: Direction;
	weight: number;
	baseline?: number;
	value?: number;
	deltaPct?: number;
};

/** The multi-objective summary of a session, when it has two or more objectives. */
export const ObjectiveSummary = obj({
	strategy: Strategy,
	baselineRun: opt(int({ min: 0 })),
	kneeRun: opt(int({ min: 0 })),
	kneeDeltaPct: opt(num()),
	frontierRuns: arr(int({ min: 0 }), { max: 32 }),
	objectives: arr(ObjectiveRow, { max: 8 }),
});
export type ObjectiveSummary = {
	strategy: Strategy;
	baselineRun?: number;
	kneeRun?: number;
	kneeDeltaPct?: number;
	frontierRuns: number[];
	objectives: ObjectiveRow[];
};

/**
 * The read-only view of a session's log, which the page and the agent both see. It is derived from
 * `.auto/log.jsonl` alone: the projection is the same one the tool answers, so the two never disagree.
 */
export const Projection = obj({
	/** Whether the session folder has a readable `.auto/log.jsonl`. */
	ready: bool(),
	/** Why the projection could not be read, when it could not. */
	error: opt(str({ max: 1000 })),
	name: opt(str({ max: 120 })),
	primaryName: str({ max: 64 }),
	primaryUnit: str({ max: 16 }),
	direction: Direction,
	currentSegment: int({ min: 0 }),
	counts: Counts,
	baseline: opt(obj({ run: int({ min: 0 }), metric: num() })),
	best: opt(
		obj({
			run: int({ min: 0 }),
			metric: num(),
			deltaPct: opt(num()),
			overallDeltaPct: opt(num()),
		}),
	),
	objectives: opt(ObjectiveSummary),
	runs: arr(RunRow, { max: 40 }),
	updatedAt: int({ min: 0 }),
});
export type Projection = {
	ready: boolean;
	error?: string;
	name?: string;
	primaryName: string;
	primaryUnit: string;
	direction: Direction;
	currentSegment: number;
	counts: { total: number; keep: number; discard: number; crash: number; checksFailed: number };
	baseline?: { run: number; metric: number };
	best?: { run: number; metric: number; deltaPct?: number; overallDeltaPct?: number };
	objectives?: ObjectiveSummary;
	runs: RunRow[];
	updatedAt: number;
};

/** A research session's dashboard (`mobrienv.autoresearch.session`). */
export const SessionView = autoresearchPlugin.view("dashboard");

/** A metric watched beside the primary one: a tradeoff monitor, never a keep on its own. */
export const SecondaryMetric = obj({
	name: MetricName,
	unit: opt(MetricUnit),
	direction: Direction,
});

/** What the page's `start` method takes: the folder, the objective, the metric and the limits a person sets. */
export const StartInput = obj({
	/** The folder on This device holding the project and its git repository. */
	workDir: WorkDir,
	/** What is being optimized, in a sentence: the session's name; left out, the folder's saved default is used. */
	name: opt(str({ min: 1, max: 120 })),
	/** The primary metric's name; left out, the folder's saved default is used. */
	metricName: opt(MetricName),
	metricUnit: opt(MetricUnit),
	direction: opt(Direction),
	/** Experiments in this segment before the loop stops itself. */
	maxIterations: opt(int({ min: 1, max: 100000 })),
	/** Metrics to watch beside the primary one, named in the plan the agent writes. */
	secondaryMetrics: opt(arr(SecondaryMetric, { max: 8 })),
});
export type StartInput = {
	workDir: string;
	name?: string;
	metricName?: string;
	metricUnit?: string;
	direction?: Direction;
	maxIterations?: number;
	secondaryMetrics?: { name: string; unit?: string; direction: Direction }[];
};

/** What the page's `start` method answers: the saved settings, and the message the page puts in the chat. */
export const StartAnswer = obj({
	config: SessionConfig,
	/** The message for the session's chat: what to optimize, where, and what the agent is to do next. */
	prompt: str({ min: 1, max: 4000 }),
});
export type StartAnswer = { config: SessionConfig; prompt: string };

/**
 * One folder's AutoResearch defaults: what a session for that folder would otherwise have to be told — its objective,
 * its metric, its direction, its objectives and limits, and the secondary metrics its plan names. A start reads them
 * for the fields it leaves out; what the start says itself always wins. One defaults thing holds one folder.
 */
export const FolderDefaults = obj({
	/** The folder on This device these defaults are for. */
	folder: WorkDir,
	name: opt(str({ min: 1, max: 120 })),
	metricName: opt(MetricName),
	metricUnit: opt(MetricUnit),
	direction: opt(Direction),
	objectives: opt(arr(Objective, { max: 8 })),
	selectionStrategy: opt(Strategy),
	maxRegressionPercent: opt(num({ min: 0, max: 1000 })),
	maxIterations: opt(int({ min: 1, max: 100000 })),
	experimentTimeGoalSeconds: opt(int({ min: 1, max: 86400 })),
	secondaryMetrics: opt(arr(SecondaryMetric, { max: 8 })),
});
export type FolderDefaults = {
	folder: string;
	name?: string;
	metricName?: string;
	metricUnit?: string;
	direction?: Direction;
	objectives?: Objective[];
	selectionStrategy?: Strategy;
	maxRegressionPercent?: number;
	maxIterations?: number;
	experimentTimeGoalSeconds?: number;
	secondaryMetrics?: { name: string; unit?: string; direction: Direction }[];
};

/**
 * A folder's AutoResearch defaults (`mobrienv.autoresearch.defaults`), keyed by its folder path. People and agents
 * make one (a person from Settings or + New, the agent from its tool); people and agents edit it with `set`, which
 * checks the fields as a session's settings are checked. Read by `autoresearch_session_start` and by the Start form
 * on a session's page.
 */
export const AutoResearchDefaultsKind = autoresearchPlugin.thing("folder-defaults", {
	version: 1,
	make: { atLeast: editor },
	input: FolderDefaults,
	state: { defaults: FolderDefaults },
	methods: {
		/** Replaces the folder's defaults with the fields given; answers the complete saved defaults. */
		set: method(FolderDefaults, FolderDefaults),
	},
	ticks: {
		read: {
			label: messages.message("tickDefaultsRead"),
			gives: ["defaults"],
			atLeast: viewer,
			for: "all",
		},
		edit: {
			label: messages.message("tickDefaultsEdit"),
			gives: ["read", "set"],
			atLeast: editor,
			for: "all",
		},
	},
});

/** What `autoresearch_defaults_set` answers: the saved defaults, or why not. */
export const DefaultsSetAnswer = union([FolderDefaults, obj({ error: str({ min: 1, max: 2000 }) })]);
export type DefaultsSetAnswer = FolderDefaults | { error: string };

/** A folder's defaults view (`mobrienv.autoresearch.defaults`). */
export const DefaultsView = autoresearchPlugin.view("folder-defaults");

/** One AutoResearch defaults thing's id (see `AutoResearchDefaultsKind`). */
export type DefaultsThingId = IdOf<typeof AutoResearchDefaultsKind>;

/**
 * One AutoResearch session: a folder on This device, its `.auto/` files and its git repository. Run gives the
 * settings, the mode and the read-only projection; Control pauses, resumes, clears and re-reads the log; Edit sets the
 * metric, objectives and limits. The benchmark itself runs through the session's agent tools. The session's agent
 * makes one in its own session with `autoresearch_session_start`, pointed at the session's folder, so a person never
 * makes the thing or picks the folder by hand. A session thing holds one folder: another folder gets another thing.
 */
export const AutoResearchSessionKind = autoresearchPlugin.thing("session", {
	version: 1,
	// People and their agents both make one: the agent starts AutoResearch in its session itself, so a person never has
	// to make the thing or point it at a folder. One thing holds one folder, so a session has one per folder it works
	// in (not `override`: a second folder gets its own thing, and the first one's log is left as it was).
	make: { atLeast: editor },
	input: SessionConfigChange,
	state: {
		config: SessionConfig,
		mode: Mode,
		projection: Projection,
	},
	methods: {
		/** Changes only the fields given and answers the complete saved settings. */
		configure: method(SessionConfigChange, SessionConfig),
		/**
		 * A person's explicit start from the thing's page: sets the folder, the objective and the metric, checks the
		 * folder is on This device, turns the loop on, and answers the message to put in the chat for the agent.
		 */
		start: method(StartInput, StartAnswer),
		/** Stops the loop without deleting history. */
		pause: method(obj({}), Mode),
		/** Turns the loop back on for a session that already has settings. */
		resume: method(obj({}), Mode),
		/** Deletes the session log and pauses the loop; nothing else is touched. */
		clear: method(obj({}), Mode),
		/** Re-reads `.auto/log.jsonl` and answers the new projection. */
		refresh: method(obj({}), Projection),
		/** The defaults saved for `workDir` on This device, or none: what the Start form fills in for the folder. */
		defaultsFor: method(obj({ workDir: WorkDir }), obj({ defaults: opt(FolderDefaults) })),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["config", "mode", "projection", "refresh"],
			atLeast: viewer,
			for: "all",
		},
		run: {
			label: messages.message("tickRun"),
			// Pause is here too: the loop stops itself at maxIterations, and the agent's tool is what sets the mode.
			gives: ["read", "configure", "pause"],
			atLeast: participant,
			for: "all",
		},
		control: {
			label: messages.message("tickControl"),
			gives: ["read", "configure", "start", "defaultsFor", "pause", "resume", "clear"],
			atLeast: participant,
			for: "people",
		},
	},
});

/** One AutoResearch session thing's id (see `AutoResearchSessionKind`). */
export type SessionThingId = IdOf<typeof AutoResearchSessionKind>;

/** One AutoResearch session thing's id as a schema. */
export const SessionThingId = str<SessionThingId>();

/** Which session a tool call is about. */
export const SessionParameter = obj({ session: SessionThingId });

/** What `autoresearch_session_start` takes: the metric, objectives and limits, and an optional folder. */
export const SessionStartInput = obj({
	/** What this session is optimizing, in a sentence; left out, the folder's saved default is used. */
	name: opt(described(str({ min: 1, max: 120 }), "The session's name: what is being optimized.")),
	metricName: opt(described(MetricName, "The primary metric's name, as the benchmark's METRIC line prints it.")),
	metricUnit: opt(described(MetricUnit, "The primary metric's unit, such as ms or MB/s.")),
	direction: opt(described(Direction, "Whether a lower or a higher value of the primary metric is better.")),
	objectives: opt(
		described(
			arr(Objective, { max: 8 }),
			"Two or more objectives to combine; one objective, or none, is single-metric mode.",
		),
	),
	selectionStrategy: opt(described(Strategy, "geomean (weighted knee, default) or pareto (full frontier).")),
	maxRegressionPercent: opt(described(num({ min: 0, max: 1000 }), "Largest regression (%) any objective may take.")),
	maxIterations: opt(described(int({ min: 1, max: 100000 }), "Experiments in this segment before the loop stops.")),
	experimentTimeGoalSeconds: opt(
		described(int({ min: 1, max: 86400 }), "Expected benchmark time, for slow-run tips."),
	),
	folder: opt(
		described(WorkDir, "The folder to work in, on This device; left out, the session's own folder is used."),
	),
});
export type SessionStartInput = {
	name?: string;
	metricName?: string;
	metricUnit?: string;
	direction?: Direction;
	objectives?: Objective[];
	selectionStrategy?: Strategy;
	maxRegressionPercent?: number;
	maxIterations?: number;
	experimentTimeGoalSeconds?: number;
	folder?: string;
};

/** What `autoresearch_session_start` answers: the session it started, where, and how it stands; or why not. */
export const SessionStartAnswer = union([
	obj({
		/** The AutoResearch session thing this session now has: pass it to the other AutoResearch tools. */
		session: SessionThingId,
		/** The folder the session works in. */
		folder: str({ min: 1, max: 4096 }),
		config: SessionConfig,
		mode: Mode,
		projection: Projection,
		/** What the session still needs before it can measure: its objective and its metric, when it has none yet. */
		missing: arr(str({ max: 40 }), { max: 8 }),
		/** What to do next: when something is missing, ask the person for it before anything runs. */
		ask: opt(str({ max: 600 })),
	}),
	obj({ error: str({ min: 1, max: 2000 }) }),
]);
export type SessionStartAnswer =
	| {
			session: SessionThingId;
			folder: string;
			config: SessionConfig;
			mode: Mode;
			projection: Projection;
			missing: string[];
			ask?: string;
	  }
	| { error: string };

/** What `autoresearch_plan` takes: the durable plan, and the benchmark harness when the agent gives one. */
export const PlanInput = obj({
	session: SessionThingId,
	/** What is being optimized, in a sentence: the workload and the goal. */
	objective: described(str({ min: 1, max: 2000 }), "What is being optimized: the workload and the goal."),
	/** Every file the agent may modify. */
	filesInScope: described(
		arr(str({ min: 1, max: 500 }), { max: 100 }),
		"Every file the agent may modify, one per entry.",
	),
	/** What must not be touched. */
	offLimits: opt(described(arr(str({ min: 1, max: 500 }), { max: 100 }), "What must not be touched.")),
	/** Hard rules the loop must keep: tests pass, precision kept, no benchmark overfitting. */
	constraints: opt(described(arr(str({ min: 1, max: 500 }), { max: 100 }), "Hard rules the loop must keep.")),
	/** Metrics watched beside the primary one, for tradeoffs: named in the plan, never a keep on their own. */
	secondaryMetrics: opt(
		described(
			arr(SecondaryMetric, { max: 8 }),
			"Metrics watched beside the primary one (a tradeoff monitor, never a keep on its own).",
		),
	),
	/** What has been tried so far: wins, insights, dead ends. */
	tried: opt(described(str({ max: 4000 }), "What has been tried so far.")),
	/** The benchmark script, written to `.auto/measure.sh`; left out, an existing one is kept as it is. */
	measure: opt(
		described(
			str({ max: 65536 }),
			"The benchmark script's text, written to .auto/measure.sh; it must print a METRIC line for each metric.",
		),
	),
	/** The correctness gate, written to `.auto/checks.sh`; left out, an existing one is kept as it is. */
	checks: opt(
		described(str({ max: 65536 }), "The correctness gate's text, written to .auto/checks.sh; it must exit 0."),
	),
	/** Rewrite files that are already there; left out, they are kept as they are. */
	replace: opt(described(bool(), "Rewrite .auto/prompt.md, .auto/measure.sh and .auto/checks.sh when they exist.")),
});
export type PlanInput = {
	session: SessionThingId;
	objective: string;
	filesInScope: string[];
	offLimits?: string[];
	constraints?: string[];
	secondaryMetrics?: { name: string; unit?: string; direction: Direction }[];
	tried?: string;
	measure?: string;
	checks?: string;
	replace?: boolean;
};

/** What `autoresearch_plan` answers: what it wrote, what it kept, and whether a harness is there; or why not. */
export const PlanAnswer = union([
	obj({
		/** The folder the plan and the harness live in. */
		folder: str({ min: 1, max: 4096 }),
		/** The files this call wrote, relative to the folder. */
		written: arr(str({ max: 200 }), { max: 8 }),
		/** The files this call left as they were, because they were already there. */
		kept: arr(str({ max: 200 }), { max: 8 }),
		/** Whether the session has a benchmark script to run. */
		hasMeasure: bool(),
		/** Whether the session has a correctness gate. */
		hasChecks: bool(),
	}),
	obj({ error: str({ min: 1, max: 2000 }) }),
]);
export type PlanAnswer =
	| { folder: string; written: string[]; kept: string[]; hasMeasure: boolean; hasChecks: boolean }
	| { error: string };

/** What `autoresearch_experiment_set` takes: the session's metric, objectives and limits. */
export const ExperimentSetInput = obj({
	session: SessionThingId,
	/** What this session is optimizing, in a sentence. */
	name: described(str({ min: 1, max: 120 }), "The session's name: what is being optimized."),
	metricName: described(MetricName, "The primary metric's name, as the benchmark's METRIC line prints it."),
	metricUnit: opt(described(MetricUnit, "The primary metric's unit, such as ms or MB/s.")),
	direction: opt(described(Direction, "Whether a lower or a higher value of the primary metric is better.")),
	objectives: opt(
		described(
			arr(Objective, { max: 8 }),
			"Two or more objectives to combine; one objective, or none, is single-metric mode.",
		),
	),
	selectionStrategy: opt(described(Strategy, "geomean (weighted knee, default) or pareto (full frontier).")),
	maxRegressionPercent: opt(described(num({ min: 0, max: 1000 }), "Largest regression (%) any objective may take.")),
	maxIterations: opt(described(int({ min: 1, max: 100000 }), "Experiments in this segment before the loop stops.")),
	experimentTimeGoalSeconds: opt(
		described(int({ min: 1, max: 86400 }), "Expected benchmark time, for slow-run tips."),
	),
});
export type ExperimentSetInput = {
	session: SessionThingId;
	name: string;
	metricName: string;
	metricUnit?: string;
	direction?: Direction;
	objectives?: Objective[];
	selectionStrategy?: Strategy;
	maxRegressionPercent?: number;
	maxIterations?: number;
	experimentTimeGoalSeconds?: number;
};

/** What `autoresearch_experiment` takes: one measured attempt. */
export const ExperimentInput = obj({
	session: SessionThingId,
	description: described(str({ min: 1, max: 500 }), "What this attempt changes, in one line."),
	hypothesis: opt(described(str({ max: 2000 }), "The hypothesis this attempt tests.")),
	command: opt(described(str({ max: 2000 }), "The benchmark command; defaults to ./.auto/measure.sh.")),
	timeoutSeconds: opt(described(int({ min: 1, max: 7200 }), "How long the benchmark may run (default 600).")),
	keep_on_tie: opt(described(bool(), "Keep a run that ties the best result instead of discarding it.")),
	revisits_run: opt(described(int({ min: 1, max: 100000 }), "The run this attempt retries.")),
	asi: opt(described(map(unknown()), "Free-form structured diagnostics to keep with the run.")),
});
export type ExperimentInput = {
	session: SessionThingId;
	description: string;
	hypothesis?: string;
	command?: string;
	timeoutSeconds?: number;
	keep_on_tie?: boolean;
	revisits_run?: number;
	asi?: Record<string, unknown>;
};

/** What `autoresearch_experiment` answers: the logged run, or why nothing was logged. */
export const ExperimentAnswer = union([
	obj({
		/** The run number this attempt got in the log. */
		run: int({ min: 1 }),
		status: RunStatus,
		metric: num(),
		/** What the model reads: the verdict, baseline, deltas, git outcome, and tips. */
		summary: str({ max: 4000 }),
		/** The bounded tail of the benchmark's output. */
		output: str({ max: 4096 }),
		/** The line about git, when git was used. */
		git: opt(str({ max: 500 })),
		/** The session's mode after the run. */
		mode: Mode,
	}),
	obj({ error: str({ min: 1, max: 2000 }) }),
]);
export type ExperimentAnswer =
	| { run: number; status: RunStatus; metric: number; summary: string; output: string; git?: string; mode: Mode }
	| { error: string };

/** What `autoresearch_status` answers: the settings, the mode, and the projection. */
export const StatusAnswer = obj({
	config: SessionConfig,
	mode: Mode,
	projection: Projection,
});
export type StatusAnswer = {
	config: SessionConfig;
	mode: Mode;
	projection: Projection;
};

/** Why a call could not run: a concise line, never a stack. */
export const Refusal = obj({ error: str({ min: 1, max: 500 }) });
export type Refusal = { error: string };

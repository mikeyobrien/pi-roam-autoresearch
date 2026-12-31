// The session's durable plan: `.auto/prompt.md`, the playbook a fresh agent — or one after compaction — reads to run
// the loop. Its headings are upstream's (skills/autoresearch-create/SKILL.md, pi-autoresearch 2.4.0): objective,
// metrics, how to run, files in scope, off limits, constraints, what's been tried. The plugin composes it from the
// fields the agent gives and the session's own settings, so the plan always says what the log says it measures.
import type { SessionConfig } from "./contract.ts";
import { formatNum } from "./engine/metrics.ts";
import { AUTO_DIR } from "./engine/paths.ts";

/** The plan's file inside the session folder. */
export const PROMPT_FILE = `${AUTO_DIR}/prompt.md`;
/** The benchmark script the plan's "How to Run" names. */
export const MEASURE_FILE = `${AUTO_DIR}/measure.sh`;
/** The optional correctness gate that runs after a passing benchmark. */
export const CHECKS_FILE = `${AUTO_DIR}/checks.sh`;

/** How much of the plan is put in the agent's context at most; the file holds all of it. */
export const PROMPT_PROMPT_MAX_CHARS = 16_000;

/** A metric the session watches beside the primary one: a tradeoff monitor, never a keep on its own. */
export type SecondaryMetric = {
	name: string;
	unit?: string;
	direction: "lower" | "higher";
};

/** What the agent tells the plan: what it optimizes, what it may touch, and what it must not. */
export type PlanFields = {
	/** What is being optimized, in a sentence: the workload and the goal. */
	objective: string;
	/** Every file the agent may modify. */
	filesInScope: readonly string[];
	/** What must not be touched. */
	offLimits?: readonly string[];
	/** Hard rules: tests pass, no benchmark overfitting, precision kept. */
	constraints?: readonly string[];
	/** Metrics watched beside the primary one, for tradeoffs. */
	secondaryMetrics?: readonly SecondaryMetric[];
	/** What has been tried so far: wins, insights, dead ends. */
	tried?: string;
};

/** A list as the plan shows it: one bullet per entry, or a dash when the agent gave none. */
function bullets(entries: readonly string[] | undefined, none: string): string {
	const kept = (entries ?? []).map((entry) => entry.trim()).filter((entry) => entry !== "");
	if (kept.length === 0) return `- ${none}`;
	return kept.map((entry) => `- ${entry}`).join("\n");
}

/** The session's metrics as the plan shows them: the primary metric, or every objective. */
function metrics(config: SessionConfig): string {
	if (config.objectives.length >= 2) {
		return config.objectives
			.map((objective) => {
				const unit = objective.unit === "" ? "" : ` (${objective.unit})`;
				const weight = objective.weight === undefined ? "" : `, weight ${objective.weight}`;
				return `- **${objective.name}**${unit}, ${objective.direction} is better${weight}`;
			})
			.join("\n");
	}
	const unit = config.metricUnit === "" ? "" : ` (${config.metricUnit})`;
	return `- **${config.metricName}**${unit}, ${config.direction} is better`;
}

/** The metrics watched beside the primary one, as the plan shows them; `undefined` when the agent named none. */
function secondary(metrics: readonly SecondaryMetric[] | undefined): string | undefined {
	const kept = (metrics ?? []).filter((metric) => metric.name.trim() !== "");
	if (kept.length === 0) return undefined;
	const shown = kept.map((metric) => {
		const unit = metric.unit === undefined || metric.unit === "" ? "" : ` (${metric.unit})`;
		return `${metric.name}${unit} ${metric.direction} is better`;
	});
	return `- **Secondary**: ${shown.join(", ")} — independent tradeoff monitors`;
}

/** The session's limits as the plan shows them. */
function limits(config: SessionConfig): string {
	const lines: string[] = [];
	if (config.selectionStrategy === "pareto" && config.objectives.length >= 2)
		lines.push("- Selection: pareto — every non-dominated keep gets its own frontier branch");
	if (config.maxRegressionPercent !== undefined)
		lines.push(`- No objective may regress more than ${config.maxRegressionPercent}%`);
	if (config.maxIterations !== undefined)
		lines.push(`- The loop stops itself after ${config.maxIterations} experiments in this segment`);
	if (config.experimentTimeGoalSeconds !== undefined)
		lines.push(`- A benchmark is expected to take about ${config.experimentTimeGoalSeconds}s`);
	return lines.length === 0 ? "- No extra limit is set" : lines.join("\n");
}

/**
 * The plan's text: upstream's playbook headings filled from `fields` and the session's settings, with the benchmark
 * contract the runner enforces spelled out. It names no file the agent may not touch beyond what it gave.
 */
export function renderPlan(config: SessionConfig, fields: PlanFields): string {
	const name = config.name.trim() === "" ? "AutoResearch session" : config.name.trim();
	const objective = fields.objective.trim();
	const watched = secondary(fields.secondaryMetrics);
	return [
		`# Autoresearch: ${name}`,
		"",
		"## Objective",
		objective === "" ? "- (not given)" : objective,
		"",
		"## Metrics",
		metrics(config),
		...(watched === undefined ? [] : [watched]),
		"",
		limits(config),
		"",
		"## How to Run",
		`\`./${MEASURE_FILE}\` — outputs \`METRIC name=number\` lines, one for every metric above.`,
		`\`./${CHECKS_FILE}\`, when present, runs after a passing benchmark and must exit 0.`,
		"Print the metric several times when a run is noisy: the plugin takes the median of the samples as the value, so",
		"one slow round cannot decide a comparison, and reports the spread beside it.",
		"The first attempt must change nothing: run the benchmark on the code as it is, so it is the baseline every",
		"later attempt is measured against. The baseline benchmark is run again until it has three samples, and the median",
		"of them is the baseline. Change one thing per attempt after that.",
		"",
		"## Files in Scope",
		bullets(fields.filesInScope, "(none given)"),
		"",
		"## Off Limits",
		bullets(fields.offLimits, "Nothing else is off limits; keep changes inside the files in scope."),
		"",
		"## Constraints",
		bullets(fields.constraints, "Do not overfit to the benchmark; prefer general improvements."),
		"",
		"## What's Been Tried",
		fields.tried === undefined || fields.tried.trim() === "" ? "- Nothing yet." : fields.tried.trim(),
		"",
	].join("\n");
}

/** One logged run as the tried list names it. */
export type TriedRun = {
	run: number;
	status: string;
	metric: number;
	description: string;
	commit?: string;
};

/** How many runs the tried list names (the newest ones), and how much text it may take. */
export const TRIED_MAX_RUNS = 12;
export const TRIED_MAX_CHARS = 2_000;

/**
 * What has been tried, from the log: one line per run of the segment, oldest first, each with its number, its status,
 * its metric, what it changed and, for a keep, the commit it made. Bounded and deterministic: the newest runs that fit
 * within TRIED_MAX_CHARS, and a line saying how many older ones are left out.
 */
export function triedList(runs: readonly TriedRun[], unit = ""): string {
	const shown = runs.slice(-TRIED_MAX_RUNS);
	const lines: string[] = [];
	let used = 0;
	for (const run of shown) {
		const commit = run.commit === undefined || run.commit === "" ? "" : ` (${run.commit})`;
		const description = run.description.length > 120 ? `${run.description.slice(0, 117)}...` : run.description;
		const line = `- #${run.run} ${run.status} ${formatNum(run.metric, unit)}${commit} — ${description}`;
		if (used + line.length + 1 > TRIED_MAX_CHARS) break;
		lines.push(line);
		used += line.length + 1;
	}
	const left = runs.length - lines.length;
	const head = left > 0 ? `- (${left} earlier runs not shown; read .auto/log.jsonl for all of them)` : undefined;
	return [...(head === undefined ? [] : [head]), ...lines].join("\n");
}

/**
 * The plan's "What's Been Tried" section as the log says it: the agent's own notes stay (unless they only say nothing
 * was tried yet) and the runs the log holds follow them. Every other section is left exactly as it was; a plan with no
 * such section gets one at its end.
 */
export function withTried(plan: string, tried: string): string {
	if (tried === "") return plan;
	const heading = "## What's Been Tried";
	const at = plan.indexOf(heading);
	if (at === -1) return `${plan.trimEnd()}\n\n${heading}\n${tried}\n`;
	const rest = plan.slice(at + heading.length);
	const next = rest.search(/\n## /);
	const authored = (next === -1 ? rest : rest.slice(0, next)).trim();
	const tail = next === -1 ? "" : rest.slice(next);
	const notes = authored === "" || /^- Nothing yet\.?$/.test(authored) ? "" : `${authored}\n`;
	return `${plan.slice(0, at)}${heading}\n${notes}${tried}${tail}`;
}

/** The placeholder name and metric the default settings carry: a session still holding them has none yet. */
export const PLACEHOLDER_NAME = "AutoResearch";
export const PLACEHOLDER_METRIC = "metric";

/** What a blank in the canned prompt says: what the person is being asked for. */
export const PLACEHOLDER_BLANK = {
	name: "[to fill in: what are we optimizing, in a sentence?]",
	metric: "[to fill in: the number the benchmark prints — the name of its METRIC line]",
};

/**
 * The fields a session still needs before it can measure anything: its objective and its metric. A session that has
 * both can run; one that lacks them starts anyway and its agent asks the person.
 */
export function missingFields(config: SessionConfig): string[] {
	const missing: string[] = [];
	if (config.name.trim() === "" || config.name.trim() === PLACEHOLDER_NAME) missing.push("name");
	if (config.metricName.trim() === "" || config.metricName.trim() === PLACEHOLDER_METRIC) missing.push("metricName");
	return missing;
}

/**
 * The message a person's explicit start puts in the session's chat: what to optimize, where, what to measure and what
 * the agent is to do next. Plain and honest: the agent still writes the plan and the benchmark itself.
 */
export function startPrompt(config: SessionConfig, secondary: readonly SecondaryMetric[] | undefined): string {
	const missing = missingFields(config);
	const objective = missing.includes("name") ? PLACEHOLDER_BLANK.name : config.name;
	const metric = missing.includes("metricName")
		? PLACEHOLDER_BLANK.metric
		: `${config.metricName}${config.metricUnit === "" ? "" : ` in ${config.metricUnit}`}, ${config.direction} is better`;
	const limits =
		config.maxIterations === undefined
			? "none given"
			: `stop after ${config.maxIterations} experiments in this segment`;
	const watched = (secondary ?? []).filter((metric) => metric.name.trim() !== "");
	const watchText =
		watched.length === 0
			? "none given"
			: watched
					.map(
						(metric) =>
							`${metric.name}${metric.unit === undefined || metric.unit === "" ? "" : ` (${metric.unit})`} (${metric.direction} is better)`,
					)
					.join(", ");
	const next =
		missing.length === 0
			? "Write the plan and the benchmark with autoresearch_plan (.auto/prompt.md, .auto/measure.sh), then run each attempt with autoresearch_experiment."
			: "Ask me for what is still blank — one or two questions at a time, with a suggestion — then call autoresearch_session_start with my answers, write the plan and the benchmark with autoresearch_plan, and run each attempt with autoresearch_experiment.";
	return [
		`Start AutoResearch in ${config.workDir ?? "(no folder)"}.`,
		`Objective: ${objective}`,
		`Metric: ${metric}`,
		`Limits: ${limits}`,
		`Secondary metrics: ${watchText}`,
		next,
	].join("\n");
}

/**
 * The plan as the agent's context gets it, within `max` characters: whole text when it fits, else its head and a line
 * saying how much is left out and where the file is.
 */
export function planPromptText(folder: string, text: string, max = PROMPT_PROMPT_MAX_CHARS): string {
	const head = `AutoResearch plan — ${folder}/${PROMPT_FILE}. Read it at the start of every session and after compaction.`;
	if (text.length <= max) return `${head}\n\n${text}`;
	const kept = text.slice(0, max);
	const cut = text.length - max;
	return `${head}\n\n${kept}\n\n… (${cut} more characters; read the file for the rest)`;
}

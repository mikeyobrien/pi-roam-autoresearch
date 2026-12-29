// Extracted from upstream `index.ts`: the `METRIC` output contract, bounded output tails, and number display.
// Upstream provenance and license: see `engine/NOTICE.md`.

/** A command's structured output line: `METRIC name=value`. */
export const METRIC_LINE_PREFIX = "METRIC";

/** Metric names that could cause prototype pollution if used as object keys. */
export const DENIED_METRIC_NAMES = new Set(["__proto__", "constructor", "prototype"]);

/** The last lines an experiment result shows the model. */
export const EXPERIMENT_MAX_LINES = 10;

/** The last bytes an experiment result shows the model. */
export const EXPERIMENT_MAX_BYTES = 4 * 1024;

/**
 * Parses structured `METRIC name=value` lines from command output.
 *
 * Names are word characters, dots or µ; values must be finite numbers. A duplicate name keeps its last value, and
 * insertion order of first occurrence is kept. Output is untrusted data: unknown names are data, never code.
 */
export function parseMetricLines(output: string): Map<string, number> {
	const metrics = new Map<string, number>();
	const regex = new RegExp(`^${METRIC_LINE_PREFIX}\\s+([\\w.µ]+)=(\\S+)\\s*$`, "gm");
	let match: RegExpExecArray | null = regex.exec(output);
	while (match !== null) {
		const name = match[1];
		if (!DENIED_METRIC_NAMES.has(name)) {
			const value = Number(match[2]);
			if (Number.isFinite(value)) metrics.set(name, value);
		}
		match = regex.exec(output);
	}
	return metrics;
}

/**
 * Every value each metric was printed with, in output order: a benchmark that repeats `METRIC name=value` reports
 * samples of the same metric, and their spread says how much the measurement moves on its own.
 */
export function parseMetricSamples(output: string): Map<string, number[]> {
	const samples = new Map<string, number[]>();
	const regex = new RegExp(`^${METRIC_LINE_PREFIX}\\s+([\\w.µ]+)=(\\S+)\\s*$`, "gm");
	let match: RegExpExecArray | null = regex.exec(output);
	while (match !== null) {
		const name = match[1];
		if (!DENIED_METRIC_NAMES.has(name)) {
			const value = Number(match[2]);
			if (Number.isFinite(value)) {
				const list = samples.get(name);
				if (list === undefined) samples.set(name, [value]);
				else list.push(value);
			}
		}
		match = regex.exec(output);
	}
	return samples;
}

/** What a metric's samples spread over: its smallest and largest value, and how many there were. */
export interface Spread {
	min: number;
	max: number;
	samples: number;
}

/** The spread of one metric's samples; `undefined` with fewer than two of them. */
export function spreadOf(samples: readonly number[] | undefined): Spread | undefined {
	if (samples === undefined || samples.length < 2) return undefined;
	return { min: Math.min(...samples), max: Math.max(...samples), samples: samples.length };
}

/** How far apart a metric's samples are: its largest value less its smallest; 0 when there is no spread to read. */
export function spreadWidth(spread: Spread | undefined): number {
	return spread === undefined ? 0 : spread.max - spread.min;
}

/** A bounded tail of command output, and whether anything was left out. */
export interface Tail {
	content: string;
	truncated: boolean;
	linesLeftOut: number;
	bytesLeftOut: number;
}

/** Keeps the last `maxLines` lines and `maxBytes` bytes of output; full output stays on disk. */
export function truncateTail(text: string, limits: { maxLines: number; maxBytes: number }): Tail {
	const trailingNewline = text.endsWith("\n");
	const lines = (trailingNewline ? text.slice(0, -1) : text).split("\n");
	const keptLines = lines.length > limits.maxLines ? lines.slice(lines.length - limits.maxLines) : lines;
	const linesLeftOut = lines.length - keptLines.length;
	let content = keptLines.join("\n") + (trailingNewline ? "\n" : "");
	let bytesLeftOut = 0;
	if (content.length > limits.maxBytes) {
		bytesLeftOut = content.length - limits.maxBytes;
		content = content.slice(content.length - limits.maxBytes);
	}
	const truncated = linesLeftOut > 0 || bytesLeftOut > 0;
	return { content, truncated, linesLeftOut, bytesLeftOut };
}

/** A number with comma-separated thousands: 15586 → "15,586". */
export function commas(n: number): string {
	const s = String(Math.round(n));
	const parts: string[] = [];
	for (let i = s.length; i > 0; i -= 3) parts.unshift(s.slice(Math.max(0, i - 3), i));
	return parts.join(",");
}

/** A number with commas, keeping `decimals` decimals of its fraction. */
export function fmtNum(n: number, decimals = 0): string {
	if (decimals > 0) {
		const int = Math.floor(Math.abs(n));
		const frac = (Math.abs(n) - int).toFixed(decimals).slice(1);
		return (n < 0 ? "-" : "") + commas(int) + frac;
	}
	return commas(n);
}

/** A metric value with its unit: integers plain, fractions to two decimals. */
export function formatNum(value: number | null, unit: string): string {
	if (value === null) return "—";
	const u = unit || "";
	if (value === Math.round(value)) return fmtNum(value) + u;
	return fmtNum(value, 2) + u;
}

/** Elapsed milliseconds as "Xm XXs" or "XXs". */
export function formatElapsed(ms: number): string {
	const totalSec = Math.floor(ms / 1000);
	const m = Math.floor(totalSec / 60);
	const s = totalSec % 60;
	if (m > 0) return `${m}m ${String(s).padStart(2, "0")}s`;
	return `${s}s`;
}

/** Percentage change of a value against a base, or null when it cannot be computed. */
export function percentChange(value: number, base: number): number | null {
	if (!Number.isFinite(value) || !Number.isFinite(base) || base === 0) return null;
	return ((value - base) / Math.abs(base)) * 100;
}

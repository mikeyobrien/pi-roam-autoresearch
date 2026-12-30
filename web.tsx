// The AutoResearch dashboard on the page: the session's mode, its primary metric, baseline and best result, the
// multi-objective summary, the recent runs, and the pause, resume, refresh and clear actions. Read-only over the
// projection the tools and the server share; nothing here edits git or `.auto/`.
import { Button, Card, Stack, Text } from "@earendil-works/elanor-react";
import { defineFacet, sessionOf, Translations, uuidv7 } from "@earendil-works/pi-roam/v1";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	BoltIcon,
	ErrorLine,
	InputRow,
	PickRow,
	type ThingViewProps,
	thingPage,
	useAction,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { useState } from "react";
import { AutoResearchSessionKind, SessionView } from "./contract.ts";
import { messages } from "./messages.ts";

/** A metric watched beside the primary one, as the form reads it. */
type Watched = { name: string; unit?: string; direction: "lower" | "higher" };

/** Reads "name:unit:lower|higher, …" as secondary metrics; entries it cannot read are left out. */
function parseSecondary(text: string): Watched[] {
	const out: Watched[] = [];
	for (const part of text.split(",")) {
		const [name, unit, direction] = part.split(":").map((piece) => piece.trim());
		if (name === undefined || name === "") continue;
		const reads = /^[\w.µ-]+$/.test(name) && name.length <= 64;
		if (!reads) continue;
		out.push({
			name,
			...(unit === undefined || unit === "" ? {} : { unit: unit.slice(0, 16) }),
			direction: direction === "higher" ? "higher" : "lower",
		});
	}
	return out.slice(0, 8);
}

export default defineFacet((_host, self) => {
	thingPage(self, AutoResearchSessionKind, {
		title: messages.message("kindTitle"),
		icon: BoltIcon,
		// A session is configuration of a folder: Settings and "+ New" show it as such.
		configuration: true,
		views: [
			{
				id: SessionView,
				title: messages.message("view"),
				area: "main",
				component: SessionScreen,
				read: ["config", "mode", "projection"],
			},
		],
	});
	self.contribute(Translations, messages.translations);
});

/** A number as the dashboard shows it: whole values plain, fractions to two decimals. */
function value(n: number | undefined): string {
	if (n === undefined || !Number.isFinite(n)) return "—";
	return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

/** A percentage change with its sign. */
function delta(pct: number | undefined): string {
	if (pct === undefined || !Number.isFinite(pct)) return "—";
	return `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
}

/** One AutoResearch session's dashboard. */
function SessionScreen({
	held,
	workspace,
}: ThingViewProps<typeof AutoResearchSessionKind, ["config", "mode", "projection"]>) {
	const { config, mode, projection } = held.data;
	const control = held.can.control;
	const read = held.can.read;
	const action = useAction(held);
	const { t } = useMessages(messages);

	// The chat a person's start asks: the session's main conversation, when this thing lives in a session.
	const session = sessionOf(workspace);
	const main = useMainConversation(session);
	const feed = useHeld(
		AgentConversation,
		main.kind === "ready" ? { session, conversation: main.main } : undefined,
		[],
	);
	const sender = feed.kind === "ready" ? feed.held : undefined;
	const submit = useAction(sender);
	const channel = sender?.can.send;

	const [folder, setFolder] = useState("");
	const [name, setName] = useState("");
	const [metric, setMetric] = useState("");
	const [unit, setUnit] = useState("");
	const [direction, setDirection] = useState<"lower" | "higher">("lower");
	const [iterations, setIterations] = useState("");
	const [secondary, setSecondary] = useState("");
	const [started, setStarted] = useState(false);

	const configured = config.workDir !== undefined;
	const statusKey = mode === "on" ? "statusOn" : mode === "paused" ? "statusPaused" : "statusOff";
	const counts = projection.counts;

	/** Sets the session from the form and asks the agent in this chat to run the research it describes. */
	const startResearch = async () => {
		if (control?.start === undefined) return;
		const limit = Number(iterations.trim());
		const secondaryMetrics = parseSecondary(secondary);
		const answer = await action.run((ctx) =>
			control.start(
				{
					workDir: folder.trim(),
					name: name.trim() === "" ? folder.trim() : name.trim(),
					metricName: metric.trim(),
					...(unit.trim() === "" ? {} : { metricUnit: unit.trim() }),
					direction,
					...(Number.isFinite(limit) && limit >= 1 ? { maxIterations: Math.floor(limit) } : {}),
					...(secondaryMetrics.length === 0 ? {} : { secondaryMetrics }),
				},
				ctx,
			),
		);
		if (answer.kind !== "done") return;
		if (channel !== undefined)
			await submit.run((ctx) =>
				channel.submit(
					{ parts: [answer.value.prompt], whenBusy: "followUp", to: "agent", requestId: uuidv7() },
					ctx,
				),
			);
		setStarted(true);
	};

	if (!configured) {
		return (
			<Stack gap="large" data-autoresearch-setup="">
				<h2>{t("setupTitle")}</h2>
				<Text>{t("setupNote")}</Text>
				<ErrorLine text={action.error} />
				{control?.start !== undefined && (
					<>
						<InputRow
							label={t("folderField")}
							description={t("folderHint")}
							value={folder}
							onChange={setFolder}
							data={{ "data-autoresearch-field": "folder" }}
						/>
						<InputRow
							label={t("nameField")}
							description={t("nameHint")}
							value={name}
							onChange={setName}
							data={{ "data-autoresearch-field": "name" }}
						/>
						<InputRow
							label={t("metricField")}
							description={t("metricHint")}
							value={metric}
							onChange={setMetric}
							data={{ "data-autoresearch-field": "metric" }}
						/>
						<InputRow
							label={t("unitField")}
							value={unit}
							onChange={setUnit}
							data={{ "data-autoresearch-field": "unit" }}
						/>
						<PickRow
							label={t("directionField")}
							options={[
								{ value: "lower", label: t("directionLower") },
								{ value: "higher", label: t("directionHigher") },
							]}
							value={direction}
							onPick={setDirection}
							data={{ "data-autoresearch-field": "direction" }}
						/>
						<InputRow
							label={t("maxIterationsField")}
							description={t("maxIterationsHint")}
							value={iterations}
							onChange={setIterations}
							data={{ "data-autoresearch-field": "iterations" }}
						/>
						<InputRow
							label={t("secondaryField")}
							description={t("secondaryHint")}
							value={secondary}
							onChange={setSecondary}
							data={{ "data-autoresearch-field": "secondary" }}
						/>
						<Button data-autoresearch-start="" pending={action.pending} onClick={() => void startResearch()}>
							{t("start")}
						</Button>
					</>
				)}
				{started && (
					<Text data-autoresearch-started="">{channel === undefined ? t("startNoChat") : t("started")}</Text>
				)}
			</Stack>
		);
	}

	return (
		<Stack gap="large">
			<Card data-autoresearch-mode={mode} label={t("objective")} value={config.name} description={t(statusKey)} />
			<div>
				<Card
					data-autoresearch-primary
					label={t("primaryMetric")}
					value={`${projection.primaryName}${projection.primaryUnit}`}
					description={`${projection.direction === "lower" ? "lower" : "higher"} is better`}
				/>
				<Card
					data-autoresearch-baseline
					label={t("baseline")}
					value={projection.baseline === undefined ? "—" : value(projection.baseline.metric)}
					description={projection.baseline === undefined ? t("noRuns") : `#${projection.baseline.run}`}
				/>
				<Card
					data-autoresearch-best
					label={t("best")}
					value={projection.best === undefined ? "—" : value(projection.best.metric)}
					description={
						projection.best === undefined
							? t("noRuns")
							: `#${projection.best.run} ${delta(projection.best.deltaPct)}`
					}
				/>
				<Card
					data-autoresearch-runs
					label={t("runs")}
					value={String(counts.total)}
					description={`${counts.keep} ${t("kept")} · ${counts.discard} ${t("discarded")} · ${counts.crash} ${t("crashed")}`}
				/>
			</div>

			<ErrorLine text={projection.error} />
			<ErrorLine text={action.error} />

			<Stack direction="row" gap="small">
				{control?.pause !== undefined && (
					<Button
						data-autoresearch-pause
						pending={action.pending}
						onClick={() => action.run((ctx) => control.pause({}, ctx))}
					>
						{t("pause")}
					</Button>
				)}
				{control?.resume !== undefined && (
					<Button
						data-autoresearch-resume
						pending={action.pending}
						onClick={() => action.run((ctx) => control.resume({}, ctx))}
					>
						{t("resume")}
					</Button>
				)}
				{read?.refresh !== undefined && (
					<Button
						data-autoresearch-refresh
						pending={action.pending}
						onClick={() => action.run((ctx) => read.refresh({}, ctx))}
					>
						{t("refresh")}
					</Button>
				)}
				{control?.clear !== undefined && (
					<Button
						data-autoresearch-clear
						pending={action.pending}
						onClick={() => {
							if (window.confirm(t("clearConfirm"))) void action.run((ctx) => control.clear({}, ctx));
						}}
					>
						{t("clear")}
					</Button>
				)}
			</Stack>

			{!projection.ready && <Text data-autoresearch-not-ready>{t("notReady")}</Text>}

			{projection.objectives !== undefined && (
				<section data-autoresearch-objectives>
					<h2>{t("strategy")}</h2>
					<Text>{`${projection.objectives.strategy} · ${t("knee")} ${
						projection.objectives.kneeRun === undefined ? "—" : `#${projection.objectives.kneeRun}`
					} ${delta(projection.objectives.kneeDeltaPct)} · ${t("frontier")} ${
						projection.objectives.frontierRuns.length === 0
							? "—"
							: projection.objectives.frontierRuns.map((run) => `#${run}`).join(", ")
					}`}</Text>
					<ul>
						{projection.objectives.objectives.map((row) => (
							<li key={row.name} data-autoresearch-objective={row.name}>
								{`${row.name} · ${value(row.value)} vs ${value(row.baseline)} · ${delta(row.deltaPct)}`}
							</li>
						))}
					</ul>
				</section>
			)}

			<section data-autoresearch-history>
				<h2>{t("runs")}</h2>
				{projection.runs.length === 0 ? (
					<Text>{t("noRuns")}</Text>
				) : (
					<ul>
						{projection.runs.map((run) => (
							<li key={run.run} data-autoresearch-run={run.run}>
								{`#${run.run} ${run.status} ${value(run.metric)} ${run.description}${
									run.commit === "" ? "" : ` (${run.commit})`
								}`}
							</li>
						))}
					</ul>
				)}
			</section>

			<Text data-autoresearch-folder>{`${t("workDir")}: ${config.workDir ?? "—"}`}</Text>
		</Stack>
	);
}

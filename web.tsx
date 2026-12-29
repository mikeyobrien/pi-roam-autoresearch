// The AutoResearch dashboard on the page: the session's mode, its primary metric, baseline and best result, the
// multi-objective summary, the recent runs, and the pause, resume, refresh and clear actions. Read-only over the
// projection the tools and the server share; nothing here edits git or `.auto/`.
import { Button, Card, Stack, Text } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import {
	BoltIcon,
	ErrorLine,
	type ThingViewProps,
	thingPage,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { AutoResearchSessionKind, SessionView } from "./contract.ts";
import { messages } from "./messages.ts";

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
function SessionScreen({ held }: ThingViewProps<typeof AutoResearchSessionKind, ["config", "mode", "projection"]>) {
	const { config, mode, projection } = held.data;
	const control = held.can.control;
	const read = held.can.read;
	const action = useAction(held);
	const { t } = useMessages(messages);

	const statusKey = mode === "on" ? "statusOn" : mode === "paused" ? "statusPaused" : "statusOff";
	const counts = projection.counts;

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

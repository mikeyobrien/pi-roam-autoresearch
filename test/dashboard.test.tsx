// The AutoResearch dashboard in a page of a real browser on a real Pi: the settings it draws, the pause and resume
// actions, the missing-log state, and what a reader without Control does not see. The projection the dashboard shows is
// read from `.auto/log.jsonl` by the server facet; `test/session-view.test.ts` covers that read with real logs.
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { AutoResearchSessionKind, SessionView } from "../contract.ts";

it("draws the session, pauses and resumes the loop", async () => {
	const page = await componentPage({ as: "participant" });
	const session = await page.make(AutoResearchSessionKind, {
		name: "Page test",
		input: {
			workDir: "/tmp/autoresearch-page-fixture-not-there",
			name: "Page test session",
			metricName: "total_ms",
			metricUnit: "ms",
		},
	});
	page.show(session, SessionView);
	await page.loaded();
	await waitFor(() => assert.ok(document.querySelector("[data-autoresearch-primary]")));
	assert.match(document.querySelector("[data-autoresearch-primary]")?.textContent ?? "", /total_ms/);
	assert.match(document.querySelector("[data-autoresearch-folder]")?.textContent ?? "", /autoresearch-page-fixture/);
	await waitFor(() => assert.ok(document.querySelector("[data-autoresearch-not-ready]")));
	assert.match(document.querySelector("[data-autoresearch-not-ready]")?.textContent ?? "", /no readable/);

	await page.user.click(await page.screen.findByRole("button", { name: "Pause" }));
	await waitFor(() =>
		assert.equal(
			document.querySelector("[data-autoresearch-mode]")?.getAttribute("data-autoresearch-mode"),
			"paused",
		),
	);
	await page.user.click(await page.screen.findByRole("button", { name: "Resume" }));
	await waitFor(() =>
		assert.equal(document.querySelector("[data-autoresearch-mode]")?.getAttribute("data-autoresearch-mode"), "on"),
	);
});

it("keeps Control away from a reader who has only Read", async () => {
	const page = await componentPage({ as: "participant" });
	const session = await page.make(AutoResearchSessionKind, {
		name: "Reader",
		input: { workDir: "/tmp/autoresearch-page-fixture-not-there", metricName: "total_ms" },
	});
	page.show(session, SessionView);
	await page.loaded();
	await waitFor(() => assert.ok(document.querySelector("[data-autoresearch-pause]")));
	await page.setRole("viewer");
	await waitFor(() => assert.equal(document.querySelector("[data-autoresearch-pause]"), null));
	assert.equal(document.querySelector("[data-autoresearch-clear]"), null);
	assert.ok(document.querySelector("[data-autoresearch-refresh]"), "a reader may still refresh the log");
});

// The AutoResearch dashboard in a page of a real browser on a real Pi: the settings it draws, the pause and resume
// actions, the missing-log state, and what a reader without Control does not see. The projection the dashboard shows is
// read from `.auto/log.jsonl` by the server facet; `test/session-view.test.ts` covers that read with real logs.
import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { waitFor } from "@testing-library/dom";
import { AutoResearchDefaultsKind, AutoResearchSessionKind, SessionView } from "../contract.ts";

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

it("starts from the form on a thing that has no folder yet", async () => {
	// A folder that is on this device, as the server checks (the page has no filesystem of its own).
	const folder = "/tmp";
	const page = await componentPage({ as: "participant" });
	// A person made this with "+ New": no folder, the default settings.
	const session = await page.make(AutoResearchSessionKind, { name: "AutoResearch session", input: {} });
	page.show(session, SessionView);
	await page.loaded();
	await waitFor(() => assert.ok(document.querySelector("[data-autoresearch-setup]")));
	assert.ok(
		document.querySelector("[data-autoresearch-setup]")?.textContent?.includes("Start research"),
		"the setup form names the action",
	);
	assert.equal(document.querySelector("[data-autoresearch-primary]"), null, "no metric card before a folder is set");

	const field = (name: string) => {
		const input = document.querySelector(`[data-autoresearch-field="${name}"]`);
		assert.ok(input !== null, `the ${name} field`);
		return input;
	};
	await page.user.type(field("folder"), folder);
	await page.user.type(field("name"), "Sorting");
	await page.user.type(field("metric"), "view_ms");
	await page.user.type(field("unit"), "ms");
	await page.user.click(await page.screen.findByRole("button", { name: "Start research" }));

	await waitFor(() => assert.ok(document.querySelector("[data-autoresearch-primary]")));
	assert.match(document.querySelector("[data-autoresearch-folder]")?.textContent ?? "", /^Folder: \/tmp$/);
	assert.equal(document.querySelector("[data-autoresearch-setup]"), null, "the form gives way to the dashboard");
	await waitFor(() =>
		assert.equal(
			document.querySelector("[data-autoresearch-mode]")?.getAttribute("data-autoresearch-mode"),
			"on",
			"starting turns the loop on",
		),
	);
});

it("fills the start form from the folder's saved defaults", async () => {
	const page = await componentPage({ as: "participant" });
	await page.make(AutoResearchDefaultsKind, {
		name: "Defaults",
		input: { folder: "/tmp", name: "Saved objective", metricName: "view_ms", metricUnit: "ms", maxIterations: 4 },
	});
	const session = await page.make(AutoResearchSessionKind, { name: "AutoResearch session", input: {} });
	page.show(session, SessionView);
	await page.loaded();
	await waitFor(() => assert.ok(document.querySelector("[data-autoresearch-setup]")));
	const field = (name: string) => {
		const input = document.querySelector(`[data-autoresearch-field="${name}"]`);
		assert.ok(input !== null, `the ${name} field`);
		return input as HTMLInputElement;
	};
	await page.user.type(field("folder"), "/tmp");
	await waitFor(() => assert.equal(field("metric").value, "view_ms", "the metric comes from the defaults"));
	assert.equal(field("name").value, "Saved objective");
	assert.equal(field("unit").value, "ms");
	assert.equal(field("iterations").value, "4");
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

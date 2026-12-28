// The Background tasks pane on page stand-ins.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, defineFacet, sessionOf } from "@earendil-works/pi-roam/v1";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { Widgets } from "pi-roam-widgets/contract.web";
import { useState } from "react";
import { type BackgroundTask, epochMs, Tasks } from "../own.ts";
import { TasksPaneView, taskRoute } from "../tasks-pane.tsx";
import web from "../web.tsx";

const workspace = ids.workspace("s1");
const session = sessionOf(workspace);

const task = (id: number, command: string, end: BackgroundTask["end"]): BackgroundTask => ({
	id,
	conversation: ROOT_CONVERSATION,
	command,
	machine: null,
	cwd: "/",
	log: "/log",
	startedAt: epochMs(Date.now() - 65_000),
	end,
});

let page: PageStandIns;
let tasks: ReturnType<typeof standInValue<BackgroundTask[]>>;
let output: string;
let stopped: number[];
let ticks: ("read" | "send")[];

beforeEach(async () => {
	tasks = standInValue<BackgroundTask[]>([]);
	output = "line 1";
	stopped = [];
	ticks = ["read", "send"];
	page = await pageStandIns(
		{
			tree: { workspace, kind: ids.kind("pi.sessions.session"), name: "S" },
			serve: [
				{
					session,
					serve: (host) =>
						host.serve(
							Tasks,
							(_params, _principal, _admitted, self) => ({
								tasks: () => tasks.watch(self),
								output: async () => output,
								stop: async ({ id }) => {
									stopped.push(id);
									return null;
								},
							}),
							{ admit: () => constant(allow({ granted: [...ticks] })) },
						),
				},
			],
			builtIns: ["things", "sessions", "transcript", "mentions", "preferences"],
			facets: [
				{ name: "drewinglis.background", facet: web },
				{ name: "drewinglis.widgets", facet: defineFacet((host) => host.serve(Widgets, { compose: () => [] })) },
			],
			address: `/w/${workspace}`,
		},
		context,
	);
});
afterEach(() => page.close(context));

/** The pane as its host draws it, its address starting at task `at`. */
function Pane({ at }: { readonly at: number | undefined }) {
	const [value, set] = useState(at);
	return (
		<TasksPaneView
			conversation={ROOT_CONVERSATION}
			route={{ value, inner: [], go: set, replace: set }}
			session={session}
		/>
	);
}

const render = (at?: number) => page.render(<Pane at={at} />);

it("says so without tasks, then lists them, the newest first, each with how it stands", async () => {
	render();
	await page.screen.findByText("No background tasks");
	const at = epochMs(Date.now());
	tasks.set([
		task(1, "make test", { how: "exited", at, code: 2 }),
		task(2, "make lint", { how: "exited", at, code: 0 }),
		task(3, "make watch", null),
	]);
	await page.screen.findByText("make test");
	const rows = page.screen.getAllByRole("listitem").map((row) => row.textContent);
	assert.match(rows[0]!, /make watch.*Running · 1m 0\ds.*Stop/);
	assert.match(rows[1]!, /make lint.*Done · 1m 0\ds$/);
	assert.match(rows[2]!, /make test.*Exit 2/);
	assert.deepEqual(page.errors, []);
});

it("opens a running task's output and follows it", async () => {
	tasks.set([task(3, "make watch", null)]);
	render();
	await page.user.click(await page.screen.findByRole("button", { name: /make watch/ }));
	await page.screen.findByText("line 1");
	output = "line 2";
	await page.screen.findByText("line 2", {}, { timeout: 4_000 });
	await page.user.click(page.screen.getByRole("button", { name: /make watch/ }));
	await waitFor(() => assert.ok(page.screen.queryByText("line 2") === null));
});

it("starts at the task its address names", async () => {
	tasks.set([task(2, "make serve", null), task(3, "make watch", null)]);
	render(2);
	await page.screen.findByText("line 1");
	const open = (name: RegExp) => page.screen.getByRole("button", { name }).getAttribute("aria-expanded");
	assert.deepEqual([open(/make serve/), open(/make watch/)], ["true", "false"]);
});

it("reads back the addresses it writes, and refuses others", () => {
	for (const value of [undefined, 12])
		assert.deepEqual(taskRoute.parse(taskRoute.format(value)), { value, inner: [] });
	for (const bad of [["x"], ["-1"], ["1", "2"]]) assert.equal(taskRoute.parse(bad), undefined);
});

it("stops a task", async () => {
	tasks.set([task(3, "make watch", null)]);
	render();
	await page.user.click(await page.screen.findByRole("button", { name: "Stop" }));
	await waitFor(() => assert.deepEqual(stopped, [3]));
});

it("offers no Stop to those who may only read", async () => {
	ticks = ["read"];
	tasks.set([task(3, "make watch", null)]);
	render();
	await page.screen.findByText("make watch");
	assert.ok(page.screen.queryByRole("button", { name: "Stop" }) === null);
});

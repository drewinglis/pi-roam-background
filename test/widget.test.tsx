// The tray's card on page stand-ins.
import assert from "node:assert/strict";
import { it } from "node:test";
import {
	allow,
	constant,
	BACKGROUND_CONTEXT as context,
	defineFacet,
	invalid,
	sessionOf,
} from "@earendil-works/pi-roam/v1";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { pageStandIns, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { type SessionSide, SessionSideProvider } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { type Widget, Widgets } from "pi-roam-widgets/contract.web";
import { TasksPane } from "../contract.web.ts";
import { type BackgroundTask, epochMs, Tasks } from "../own.ts";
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
const done = { how: "exited", at: epochMs(Date.now()), code: 0 } as const;

/** The widgets the plugin adds, as a tray would draw them. */
function Tray() {
	const widgets = useRegistry(Widgets) ?? [];
	return widgets.map(({ part, component: Content }) => <Content key={part} session={session} />);
}

it("lists the running commands alone, the newest first, each opening in the pane, and nothing once none runs", async () => {
	const tasks = standInValue<BackgroundTask[]>([task(1, "make lint", done)]);
	const page = await pageStandIns(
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
								output: async () => "",
								stop: async () => {
									throw invalid("args", "not asked for");
								},
							}),
							{ admit: () => constant(allow({ granted: ["read"] })) },
						),
				},
			],
			builtIns: ["things", "sessions", "transcript", "mentions", "preferences"],
			facets: [
				{ name: "drewinglis.background", facet: web },
				{
					name: "drewinglis.widgets",
					facet: defineFacet((host) =>
						host.serve(Widgets, { compose: (table) => table.flatMap(({ value }): readonly Widget[] => value) }),
					),
				},
			],
			address: `/w/${workspace}`,
		},
		context,
	);
	try {
		const opened: unknown[][] = [];
		const side: SessionSide = { area: "area", open: (...args: unknown[]) => void opened.push(args) };
		page.render(
			<SessionSideProvider value={side}>
				<Tray />
			</SessionSideProvider>,
		);
		tasks.set([task(1, "make lint", done), task(2, "make watch", null), task(3, "make serve", null)]);
		await page.screen.findByText("make serve");
		const rows = page.screen.getAllByRole("listitem").map((row) => row.textContent);
		assert.equal(rows.length, 2);
		assert.match(rows[0]!, /^make serve1m 0\ds$/);
		assert.match(rows[1]!, /^make watch1m 0\ds$/);
		await page.user.click(page.screen.getByRole("button", { name: /make watch/ }));
		assert.deepEqual(opened, [[TasksPane, 2]]);
		tasks.set([task(1, "make lint", done), task(2, "make watch", done), task(3, "make serve", done)]);
		await waitFor(() => assert.ok(page.screen.queryByRole("list") === null));
		assert.deepEqual(page.errors, []);
	} finally {
		await page.close(context);
	}
});

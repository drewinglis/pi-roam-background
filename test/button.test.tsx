// The button on page stand-ins: there only while the agent waits for a command, and for those who may send.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context, sessionOf } from "@earendil-works/pi-roam/v1";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { ids, ROOT_CONVERSATION } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { Widgets } from "pi-roam-widgets/contract.web";
import { Foreground } from "../own.ts";
import web, { MoveButton } from "../web.tsx";

const workspace = ids.workspace("s1");
const session = sessionOf(workspace);
const conversation = ROOT_CONVERSATION;
const agent = ids.thing("a1", AgentKind);

const conversations = (kind: "busy" | "idle") => ({
	rows: [{ conversation, name: "S", model: null, location: null, run: { kind }, lastActivityAt: 0 }],
	more: false,
});
const running = (kind: "busy" | "idle") => standInValue(conversations(kind));

let page: PageStandIns;
let commands: ReturnType<typeof standInValue<string[]>>;
let agents: ReturnType<typeof running>;
let ticks: ("read" | "send")[];
let asked: number;
let moves: number;

beforeEach(async () => {
	commands = standInValue<string[]>(["npm test"]);
	agents = running("busy");
	ticks = ["read", "send"];
	asked = 0;
	moves = 0;
	page = await pageStandIns(
		{
			tree: {
				workspace,
				kind: ids.kind("pi.sessions.session"),
				name: "S",
				things: [{ thing: agent, kind: AgentKind.name, name: "Agent", ticks: ["read", "send"] }],
			},
			serve: [
				// Cast: its methods are left out, the button calls none.
				standIn(AgentKind, ({ self }) => {
					const none = { rows: [], more: false };
					const lists = { settings: none, subagents: none, archivedSubagents: none };
					const rest = Object.entries({ ...lists, model: null, location: null, main: conversation });
					return {
						...Object.fromEntries(rest.map(([name, value]) => [name, standInValue(value).watch(self)])),
						conversations: agents.watch(self),
					} as never;
				}),
				{
					session,
					serve: (host) =>
						host.serve(
							Foreground,
							(_params, _principal, _admitted, self) => {
								asked++;
								return {
									commands: () => commands.watch(self),
									moveAll: async () => {
										moves++;
										commands.set([]);
										return null;
									},
								};
							},
							{ admit: () => constant(allow({ granted: [...ticks] })) },
						),
				},
			],
			builtIns: ["things", "sessions", "transcript", "mentions", "preferences"],
			facets: [{ name: "drewinglis.background", facet: web }],
			address: `/w/${workspace}`,
		},
		context,
	);
});
afterEach(() => page.close(context));

const render = () =>
	page.render(<MoveButton focus={() => {}} insert={() => {}} where={{ workspace, session, conversation }} />);
const button = () => page.screen.queryByRole("button", { name: "Move to background" });

it("moves the command, and is gone once there is none", async () => {
	render();
	await page.user.click(await page.screen.findByRole("button", { name: "Move to background" }, { timeout: 4_000 }));
	await waitFor(() => assert.ok(button() === null));
	assert.equal(moves, 1);
	// Without the widget tray, only a note that nothing takes the widget.
	assert.deepEqual(page.errors, [
		{ kind: "registry_undeclared", registry: Widgets.name, plugins: ["drewinglis.background"] },
	]);
});

it("lets go of the worker once the agent is idle", async () => {
	render();
	await page.screen.findByRole("button", { name: "Move to background" }, { timeout: 4_000 });
	agents.set(conversations("idle"));
	await waitFor(() => assert.ok(button() === null));
	assert.equal(asked, 1);
});

it("is not there for those who may only read", async () => {
	ticks = ["read"];
	render();
	await waitFor(() => assert.equal(asked, 1));
	await new Promise((resolve) => setTimeout(resolve, 2_500));
	assert.ok(button() === null);
});

it("does not show for a command that ends soon", async () => {
	render();
	await waitFor(() => assert.equal(asked, 1));
	await new Promise((resolve) => setTimeout(resolve, 1_200));
	commands.set([]);
	await new Promise((resolve) => setTimeout(resolve, 100));
	commands.set(["npm run build"]);
	await new Promise((resolve) => setTimeout(resolve, 1_200));
	assert.ok(button() === null);
});

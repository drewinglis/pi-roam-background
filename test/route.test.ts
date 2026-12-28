// The page's way to a running command: a person's connection, the server, and the session's own worker process.
import assert from "node:assert/strict";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	idOf,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	owner as machineOwner,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { Foreground } from "../own.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

it("moves a command a person sees running", async () => {
	const folder = await mkdtemp(join(tmpdir(), "pi-roam-background-"));
	const plugin = join(folder, "plugin");
	for (const file of await readdir(ROOT))
		if (/^(plugin|package)\.json$|\.(tsx?|css)$/.test(file)) await cp(join(ROOT, file), join(plugin, file));
	const widgets = "node_modules/pi-roam-widgets";
	await cp(join(ROOT, widgets), join(plugin, widgets), { recursive: true });
	const t = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	try {
		const owner = await machineOwner(t, context);
		const session = await t.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const pi = await things.pi({}, ctx);
			const script = [callAnswer("bash", { command: "sleep 4; echo end" }), "Moved.", "Ended."];
			const provider = await testModelProvider(t, { workspace: pi, by: owner, script }, ctx);
			const by = { kind: "person", person: owner.person } as const;
			const input = { model: { provider, model: ids.model("faux-1"), thinking: "off" } } as const;
			return sessionOf(
				(await makeWorkspace(things, SessionWorkspace, { workspace: pi, name: "S", input, by }, ctx)).workspace,
			);
		}, context);
		const client = await t.client(owner, context);
		await client.root(async (ctx) => {
			const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
			const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the agent", ctx))).rows;
			const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
			const conversation = (await until(agent.main, (key) => key !== null, within("its conversation", ctx)))!;
			const feed = await ctx.get(AgentConversation, { session, conversation });
			const start = Date.now();
			await withTicks(feed, "send")!.submit({ parts: ["Go."], whenBusy: "steer", requestId: uuidv7() }, ctx);
			const runOf = (list: { rows: readonly { conversation: string; run: { kind: string } }[] }) =>
				list.rows.find((each) => each.conversation === conversation)?.run.kind;
			// What the page waits for before it asks the worker.
			await until(agent.conversations, (list) => runOf(list) === "busy", within("the run", ctx));
			const foreground = withTicks(await ctx.get(Foreground, { session, conversation }), "send")!;
			assert.deepEqual(await until(foreground.commands, (now) => now.length > 0, within("the command", ctx)), [
				"sleep 4; echo end",
			]);
			await foreground.moveAll({}, ctx);
			await until(foreground.commands, (now) => now.length === 0, within("the move", ctx));
			await until(agent.conversations, (list) => runOf(list) === "idle", within("the run's end", ctx));
			assert.ok(Date.now() - start < 3_800, "the run waited for the command");
		}, context);
		assert.deepEqual(t.errors, []);
	} finally {
		await t.close(context);
		await rm(folder, { recursive: true, force: true });
	}
});

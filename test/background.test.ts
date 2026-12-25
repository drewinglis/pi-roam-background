// End to end: a real Pi Roam server, a session's worker with this plugin and the built-in coding tools, and a scripted
// model.
import assert from "node:assert/strict";
import { appendFile, cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	idOf,
	ThingsList,
	until,
	type WorkspaceId,
	withCancel,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { Things } from "@earendil-works/pi-roam/v1/server";
import {
	builtInPlugin,
	owner as machineOwner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { CodingToolsKind } from "@earendil-works/pi-roam/v1/tools";
import { fauxAssistantMessage, fauxText, fauxToolCall, ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import { type BackgroundTask, Foreground, Tasks } from "../own.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let t: TestServer;
let h: TestHarness;
let folder: string;
let plugin: string;
let pi: WorkspaceId;
let owner: PagePerson;
/** The text of every user message the model's requests held, the newest request's. */
let heard: string[];
/** The tools the newest request offered, each with its parameters as JSON. */
let offered: Map<string, string>;

beforeEach(async () => {
	heard = [];
	offered = new Map();
	folder = await mkdtemp(join(tmpdir(), "pi-roam-background-"));
	// A copy of the plugin alone: a server takes the Pi Roam in this repository's `node_modules` for plugins inside it.
	plugin = join(folder, "plugin");
	for (const file of await readdir(ROOT))
		if (file === "plugin.json" || file.endsWith(".ts")) await cp(join(ROOT, file), join(plugin, file));
	t = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(t, context);
	pi = await t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const client = await t.client(owner, context);
	const machine = await client.root(async (ctx) => {
		const things = await ctx.get(ThingsList, { workspace: pi, kind: ThisDevice.name, from: "" });
		const [row] = (await until(things.list, (list) => list.rows.length > 0, within("This device", ctx))).rows;
		return idOf(ThisDevice, row!)!;
	}, context);
	h = await testHarness(
		t,
		{
			plugins: [plugin, builtInPlugin("tools"), builtInPlugin("environments")],
			location: { machine: machine as never, folder: folder as never },
		},
		context,
	);
});

afterEach(async () => {
	try {
		await h?.close(context);
	} finally {
		await t?.close(context);
		await rm(folder, { recursive: true, force: true });
	}
});

type Step = Parameters<TestHarness["respond"]>[0][number];

/** Scripts the model: each answer also records what its request held. */
function script(...answers: (ReturnType<typeof fauxToolCall> | string)[]): void {
	h.respond(
		answers.map(
			(answer): Step =>
				(request) => {
					const { messages } = request as unknown as {
						messages: {
							role: string;
							content: string | { type: string; text?: string }[];
							toolsAdded?: { name: string; parameters: unknown }[];
						}[];
					};
					offered = new Map(
						messages.flatMap(({ toolsAdded }) =>
							(toolsAdded ?? []).map(({ name, parameters }) => [name, JSON.stringify(parameters)] as const),
						),
					);
					heard = messages
						.filter(({ role }) => role === "user")
						.map(({ content }) =>
							typeof content === "string" ? content : content.map((part) => part.text ?? "").join("\n"),
						);
					return typeof answer === "string"
						? fauxAssistantMessage([fauxText(answer)])
						: fauxAssistantMessage([answer], { stopReason: "toolUse" });
				},
		),
	);
}

const bash = (args: { command: string; timeout?: number; run_in_background?: boolean }) => fauxToolCall("bash", args);

/** Waits until the model was sent the report of a background command. */
async function report(): Promise<string> {
	const end = Date.now() + 20_000;
	for (;;) {
		const found = heard.filter((text) => text.includes("Background command"));
		if (found.length > 0) return found.at(-1)!;
		assert.ok(Date.now() < end, `no report; heard ${JSON.stringify(heard)}, errors ${JSON.stringify(h.errors)}`);
		await sleep(25);
	}
}

/** Waits until `file` holds exactly `text`. */
async function holds(file: string, text: string): Promise<void> {
	const end = Date.now() + 1_500;
	while ((await readFile(file, "utf8")) !== text) {
		assert.ok(Date.now() < end, `${file} holds ${await readFile(file, "utf8")}`);
		await sleep(10);
	}
}

const reports = () => heard.filter((text) => text.includes("Background command")).length;

/** Moves the agent's command to the background on its worker, once `file` is there (the command runs then). */
async function move(file: string): Promise<readonly string[]> {
	while (!(await readdir(folder)).includes(file)) await sleep(10);
	return h.host.root(async (ctx) => {
		const conversation = conversationKey(ROOT_CONVERSATION_ID);
		const foreground = await ctx.get(Foreground, { session: h.session, conversation });
		const send = withTicks(foreground, "send")!;
		const commands = await until(send.commands, (now) => now.length > 0, within("the command", ctx));
		await send.moveAll({}, ctx);
		await until(send.commands, (now) => now.length === 0, within("the command moved", ctx));
		return commands;
	}, context);
}

/** Runs `use` with the session's tasks, as the pane has them. */
async function pane<T>(
	use: (at: {
		until(test: (tasks: readonly BackgroundTask[]) => boolean): Promise<readonly BackgroundTask[]>;
		output(id: number): Promise<string>;
		stop(id: number): Promise<null>;
	}) => Promise<T>,
): Promise<T> {
	return h.host.root(async (ctx) => {
		const tasks = withTicks(await ctx.get(Tasks, { session: h.session }), "send")!;
		return use({
			until: (test) => until(tasks.tasks, test, within("the tasks", ctx)),
			output: (id) => tasks.output({ id }, ctx),
			stop: (id) => tasks.stop({ id }, ctx),
		});
	}, context);
}

it("answers at once, and wakes the idle agent when the command ends", async () => {
	script(
		bash({ command: "echo first; sleep 2; echo last; exit 3", run_in_background: true }),
		"Started.",
		"I saw it end.",
	);
	const before = Date.now();
	assert.equal((await h.ask("Go.", context)).status, "done");
	assert.ok(Date.now() - before < 1_800, "the run waited for the command");
	const [result] = h.results();
	assert.equal(result!.isError, false, result!.text);
	assert.match(result!.text, /Running in the background as task \d+/);
	const log = /Output: (\S+)/.exec(result!.text)![1]!;
	await holds(log, "first\n");
	assert.equal(reports(), 0);

	const text = await report();
	assert.match(text, /ended with exit code 3/);
	assert.match(text, /first\nlast/);
	assert.ok(text.includes(log));
	assert.match(offered.get("bash") ?? "", /run_in_background/);
	assert.ok(offered.has("task_stop"));
	assert.deepEqual(h.errors, []);
});

it("runs an ordinary command as the built-in bash does", async () => {
	script(bash({ command: "pwd; exit 4" }), "Done.");
	await h.ask("Go.", context);
	const [result] = h.results();
	assert.equal(result!.isError, true);
	assert.match(result!.text, new RegExp(folder));
	assert.match(result!.text, /exited with code 4/);
	await sleep(300);
	assert.equal(reports(), 0);
});

it("lets the agent work while the command runs", async () => {
	script(
		bash({ command: "sleep 3; echo slow", run_in_background: true }),
		bash({ command: "echo quick" }),
		"Both going.",
		"All done.",
	);
	await h.ask("Go.", context);
	assert.match(h.results()[1]!.text, /quick/);
	assert.equal(reports(), 0);
	assert.match(await report(), /exit code 0[\s\S]*slow/);
});

it("stops a command at its timeout and says so", async () => {
	script(bash({ command: "echo on; sleep 30", timeout: 1, run_in_background: true }), "Started.", "Late.");
	await h.ask("Go.", context);
	assert.match(await report(), /timeout of 1 seconds[\s\S]*on/);
});

it("stops a command by its id, killing it, with no report", async () => {
	const marker = join(folder, "marker");
	script(bash({ command: `sleep 2; touch ${marker}`, run_in_background: true }), "Started.");
	await h.ask("Go.", context);
	const id = Number(/task (\d+)/.exec(h.results()[0]!.text)![1]);
	script(fauxToolCall("task_stop", { task_id: id }), "Stopped.", "Unexpected.");
	await h.ask("Stop it.", context);
	assert.match(h.results().at(-1)!.text, /Stopped background command/);
	await sleep(2_500);
	assert.equal((await readdir(folder)).includes("marker"), false);
	assert.equal(reports(), 0);
});

it("refuses to stop what is no background command", async () => {
	script(fauxToolCall("task_stop", { task_id: 1 }), "Oh.");
	await h.ask("Go.", context);
	assert.equal(h.results()[0]!.isError, true);
	assert.match(h.results()[0]!.text, /no background command 1/);
});

it("reports a command a restart cut off as unknown, and never runs it again", async () => {
	const runs = join(folder, "runs");
	script(
		bash({ command: `echo run >> ${runs}; sleep 5; echo finished`, run_in_background: true }),
		"Started.",
		"Cut.",
	);
	await h.ask("Go.", context);
	while (!(await readdir(folder)).includes("runs")) await sleep(25);
	await h.restart(context);
	await h.harness(context);
	assert.match(await report(), /interrupted by a restart of Pi: its result is unknown/);
	await sleep(500);
	assert.equal(await readFile(runs, "utf8"), "run\n");
	assert.equal(reports(), 1);
});

it("keeps its bash through an apply, and says what became of a command running then", async () => {
	const runs = join(folder, "runs");
	script(
		bash({ command: `echo run >> ${runs}; sleep 3; echo finished`, run_in_background: true }),
		"Started.",
		"Ended.",
	);
	await h.ask("Go.", context);
	while (!(await readdir(folder)).includes("runs")) await sleep(25);
	await appendFile(join(plugin, "worker.ts"), "\n// An edit.\n");
	await t.apply(context);
	await h.reload(context);
	const text = await report();
	assert.match(text, /exit code 0[\s\S]*finished|its result is unknown/);
	assert.equal(await readFile(runs, "utf8"), "run\n");
	assert.equal(reports(), 1);
	script(bash({ command: "echo again", run_in_background: true }), "Started.", "Ended.");
	await h.ask("Again.", context);
	assert.match(h.results().at(-1)!.text, /Running in the background/);
});

it("refuses while the coding tools switch bash off", async () => {
	const client = await t.client(owner, context);
	await client.root(async (ctx) => {
		const things = await ctx.get(ThingsList, { workspace: pi, kind: CodingToolsKind.name, from: "" });
		const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the coding tools", ctx))).rows;
		const thing = await ctx.get(CodingToolsKind.contract, { workspace: pi, thing: idOf(CodingToolsKind, row!)! });
		await withTicks(thing, "edit")!.switchTool({ tool: "bash", on: false }, ctx);
	}, context);
	await sleep(500);
	const ran = join(folder, "ran");
	script(bash({ command: `touch ${ran}` }), bash({ command: `touch ${ran}`, run_in_background: true }), "Refused.");
	await h.ask("Go.", context);
	assert.deepEqual(
		h.results().map(({ isError }) => isError),
		[true, true],
	);
	assert.match(h.results()[0]!.text, /switched off/);
	assert.equal((await readdir(folder)).includes("ran"), false);
});

it("starts one from a script too", async () => {
	const code = 'return await tools.bash({ command: "echo scripted", run_in_background: true });';
	script(fauxToolCall("codemode", { code }), "Started.", "Ended.");
	await h.ask("Go.", context);
	assert.match(h.results()[0]!.text, /Running in the background/);
	assert.match(await report(), /exit code 0[\s\S]*scripted/);
});

it("moves a running command to the background, the same process going on", async () => {
	const command = `echo $$ > ${folder}/pid; echo before; sleep 3; echo after; echo $$ > ${folder}/end; exit 5`;
	script(bash({ command }), "Moved, then.", "I saw it end.");
	const before = Date.now();
	const asked = h.ask("Go.", context);
	assert.deepEqual(await move("pid"), [command]);
	assert.equal((await asked).status, "done");
	assert.ok(Date.now() - before < 2_800, "the run waited for the command");
	const [result] = h.results();
	assert.equal(result!.isError, false, result!.text);
	assert.match(result!.text, /The user moved this command to the background[\s\S]*so far:\nbefore/);
	const log = /Output: (\S+)/.exec(result!.text)![1]!;
	await holds(log, "before\n");
	const text = await report();
	assert.match(text, /ended with exit code 5/);
	assert.match(text, /before\nafter/);
	assert.equal(await readFile(log, "utf8"), "before\nafter\n");
	assert.equal(await readFile(join(folder, "pid"), "utf8"), await readFile(join(folder, "end"), "utf8"));
	assert.equal(reports(), 1);
	assert.deepEqual(h.errors, []);
});

it("keeps all a moved command prints, in order", async () => {
	const command = `touch ${folder}/on; sleep 1; for i in $(seq 1 20000); do echo line $i; done`;
	script(bash({ command }), "Moved.", "Ended.");
	const asked = h.ask("Go.", context);
	await move("on");
	await asked;
	const log = /Output: (\S+)/.exec(h.results()[0]!.text)![1]!;
	assert.match(await report(), /exit code 0/);
	const lines = Array.from({ length: 20_000 }, (_, i) => `line ${i + 1}\n`).join("");
	assert.equal((await readFile(log, "utf8")) === lines, true, "the log is not whole");
});

it("stops a moved command by its id, killing it", async () => {
	script(bash({ command: `touch ${folder}/on; sleep 2; touch ${folder}/marker` }), "Moved.");
	const asked = h.ask("Go.", context);
	await move("on");
	await asked;
	const id = Number(/task (\d+)/.exec(h.results()[0]!.text)![1]);
	script(fauxToolCall("task_stop", { task_id: id }), "Stopped.", "Unexpected.");
	await h.ask("Stop it.", context);
	assert.match(h.results().at(-1)!.text, /Stopped background command/);
	await sleep(2_500);
	assert.equal((await readdir(folder)).includes("marker"), false);
	assert.equal(reports(), 0);
});

it("keeps a moved command's timeout", async () => {
	script(bash({ command: `touch ${folder}/on; sleep 30`, timeout: 2 }), "Moved.", "Late.");
	const asked = h.ask("Go.", context);
	await move("on");
	await asked;
	assert.match(await report(), /timeout of 2 seconds/);
});

it("reports a moved command a restart cut off as unknown, and kills it", async () => {
	script(bash({ command: `touch ${folder}/on; sleep 2; touch ${folder}/marker` }), "Moved.", "Cut.");
	const asked = h.ask("Go.", context);
	await move("on");
	await asked;
	await h.restart(context);
	await h.harness(context);
	assert.match(await report(), /its result is unknown/);
	await sleep(2_500);
	assert.equal((await readdir(folder)).includes("marker"), false);
	assert.equal(reports(), 1);
});

it("kills an ordinary command when the person stops the run", async () => {
	script(bash({ command: `touch ${folder}/on; sleep 2; touch ${folder}/marker` }), "Unexpected.");
	const asked = h.ask("Go.", context);
	while (!(await readdir(folder)).includes("on")) await sleep(10);
	const { durable } = await h.harness(context);
	await (await durable.root(context)).abort(context);
	assert.notEqual((await asked).status, "done");
	await sleep(2_500);
	assert.equal((await readdir(folder)).includes("marker"), false);
});

it("lists a command while it runs, with its output so far, and once it ended, across a restart", async () => {
	await pane(async (at) => assert.deepEqual(await at.until(() => true), []));
	const command = "echo one; sleep 2; echo two; exit 7";
	script(bash({ command, run_in_background: true }), "Started.", "Ended.");
	await h.ask("Go.", context);
	await pane(async (at) => {
		const [task] = await at.until((tasks) => tasks.length === 1);
		assert.equal(task!.command, command);
		assert.equal(task!.end, null);
		while ((await at.output(task!.id)) !== "one") await sleep(20);
		const [over] = await at.until(([only]) => only!.end !== null);
		assert.ok(over!.end!.how === "exited" && over!.end!.code === 7, JSON.stringify(over));
		assert.ok(over!.end!.at - over!.startedAt >= 1_900);
		assert.equal(await at.output(over!.id), "one\ntwo");
	});
	await report();
	await h.restart(context);
	await pane(async (at) => {
		const [kept] = await at.until((tasks) => tasks.length === 1);
		assert.equal(kept!.end?.how, "exited");
	});
	assert.deepEqual(h.errors, []);
});

it("stops a command from the pane: it is killed, and its agent reads of it without being woken", async () => {
	const command = `touch ${folder}/on; sleep 2; touch ${folder}/marker`;
	script(bash({ command, run_in_background: true }), "Started.");
	await h.ask("Go.", context);
	while (!(await readdir(folder)).includes("on")) await sleep(10);
	await pane(async (at) => {
		const [task] = await at.until((tasks) => tasks.length === 1);
		script("Woken.");
		await at.stop(task!.id);
		await at.until(([only]) => only!.end?.how === "stopped");
	});
	await sleep(2_500);
	assert.equal((await readdir(folder)).includes("marker"), false);
	assert.equal(reports(), 0);
	script("I see.");
	await h.ask("What now?", context);
	assert.equal(heard.filter((text) => /The user stopped background command \d+/.test(text)).length, 1);
});

it("lists moved, timed out and cut off commands as such", async () => {
	script(
		bash({ command: "sleep 30", timeout: 1, run_in_background: true }),
		bash({ command: `touch ${folder}/on; sleep 30` }),
		"Moved.",
		"Told.",
		"Told.",
	);
	const asked = h.ask("Go.", context);
	await move("on");
	await asked;
	await pane((at) => at.until((tasks) => tasks[0]?.end?.how === "timeout" && tasks[1]?.end === null));
	await h.restart(context);
	await h.harness(context);
	await pane((at) => at.until((tasks) => tasks[0]?.end?.how === "timeout" && tasks[1]?.end?.how === "unknown"));
});

/** Watches the agent's command as an open page does while `use` runs, then leaves as a closed page does. */
async function watching(use: () => Promise<void>): Promise<void> {
	const page = withCancel(context);
	const seen = Promise.withResolvers<void>();
	const left = h.host
		.root(async (ctx) => {
			const conversation = conversationKey(ROOT_CONVERSATION_ID);
			const foreground = withTicks(await ctx.get(Foreground, { session: h.session, conversation }), "read")!;
			await until(foreground.commands, (now) => now.length > 0, within("the command", ctx));
			seen.resolve();
			await until(foreground.commands, () => false, ctx);
		}, page.context)
		.catch((error: unknown) => seen.reject(error));
	await seen.promise;
	await use();
	page.cancel();
	await left;
}

for (const [how, change] of [
	["applied anew", async () => appendFile(join(plugin, "worker.ts"), "\n// An edit.\n")],
	[
		"removed",
		async () =>
			writeFile(
				join(plugin, "worker.ts"),
				'import { defineFacet } from "@earendil-works/pi-roam/v1";\nexport default defineFacet(() => {});\n',
			),
	],
] as const)
	it(`lets a command a page watches finish as itself while the plugin is ${how}`, async () => {
		script(bash({ command: "sleep 4; echo finished" }), "Done.");
		const asked = h.ask("Go.", context);
		await watching(async () => {
			await change();
			await t.apply(context);
			await h.reload(context);
		});
		assert.equal((await asked).status, "done");
		const [result] = h.results();
		assert.equal(result!.isError, false, result!.text);
		assert.match(result!.text, /finished/);
	});

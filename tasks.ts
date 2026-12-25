// The session's background commands, running and ended, as its store keeps them for the pane. Each is written in the
// commit that starts or ends its job, so the list never differs from what runs.

import {
	BACKGROUND_CONTEXT,
	type Context,
	type FacetHost,
	invalid,
	type PiRoamPrincipal,
	reportError,
	until,
} from "@earendil-works/pi-roam/v1";
import { conversationId, inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { admitBySessionAccess, defineDoc, type TaskId, type Tx } from "@earendil-works/pi-roam/v1/worker";
import { type OpenHarness, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { tailOf } from "./log.ts";
import { type BackgroundTask, type End, Tasks } from "./own.ts";
import { backgroundPlugin } from "./plugin.ts";

/** The most commands kept: past it, the oldest ended ones go. */
export const KEPT = 50;

/** The most output the pane shows of a command, from its end. */
const SHOWN_BYTES = 64 * 1024;

export const TasksDoc = defineDoc<{ tasks: BackgroundTask[] }>({
	kind: backgroundPlugin.id("tasks"),
	version: 1,
	scope: "session",
	initial: () => ({ tasks: [] }),
	checkpointWhen: () => true,
});

/** Records in `tx` that a command started. */
export async function started(tx: Tx, task: Omit<BackgroundTask, "end">): Promise<void> {
	const doc = await tx.doc(TasksDoc);
	doc.tasks.push({ ...task, end: null });
	while (doc.tasks.length > KEPT) {
		const oldest = doc.tasks.findIndex(({ end }) => end !== null);
		if (oldest === -1) return;
		doc.tasks.splice(oldest, 1);
	}
}

/** Records in `tx` how the command of job `id` ended. */
export async function ended(tx: Tx, id: TaskId, end: End): Promise<void> {
	const task = (await tx.doc(TasksDoc)).tasks.find((each) => each.id === Number(id));
	if (task !== undefined) task.end = end;
}

export function serveTasks(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		Tasks,
		(_params, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			self.retryOn(harness);
			const doc = self.follow(harness, async (open: OpenHarness, observer, ctx) => {
				const observed = await open.durable.observeDoc(TasksDoc, observer, ctx);
				if (observed !== undefined) return observed;
				// Durable observes only a document that is there.
				await open.durable.commit(async (tx) => void (await tx.doc(TasksDoc)), ctx);
				return (await open.durable.observeDoc(TasksDoc, observer, ctx))!;
			});
			const find = async (id: number, ctx: Context) => {
				const open = (await until(harness, (now) => now !== undefined, ctx))!;
				const task = (await open.durable.snapshot(TasksDoc, ctx))?.tasks.find((each) => each.id === id);
				if (task === undefined) throw invalid("args", `background: no command ${id} here`);
				return { open, task };
			};
			return {
				tasks: () => self.derive([doc], ([now]) => now?.tasks ?? []),
				output: async ({ id }, ctx) => {
					const { open, task } = await find(id, ctx);
					const { machine, cwd: folder, log } = task;
					const env = machine === null ? undefined : await open.env({ machine, folder }, ctx);
					return env === undefined ? "" : tailOf(env, log, ctx, SHOWN_BYTES);
				},
				stop: async ({ id }, ctx) => {
					const { open, task } = await find(id, ctx);
					const job = id as unknown as TaskId;
					if ((await open.durable.abortTask(job, ctx)) === "terminal") return null;
					await open.durable.waitForTask(job, ctx);
					await tellStopped(open, task).catch((error) =>
						reportError("background: the agent wasn't told of a stop", error, BACKGROUND_CONTEXT),
					);
					return null;
				},
			};
		},
		{ admit: admitBySessionAccess(Tasks) },
	);
}

/** Tells the agent that a person stopped its command, without starting a run: its model reads it with its next input. */
async function tellStopped(open: OpenHarness, { id, command, conversation }: BackgroundTask): Promise<void> {
	const agent = await open.durable.conversation(conversationId(conversation), BACKGROUND_CONTEXT);
	const { content, entry } = inputDraft(
		{ kind: "plugin", plugin: backgroundPlugin.name, name: "Background command" },
		`The user stopped background command ${id}.\nCommand: ${command}`,
		[],
	);
	const message = { role: "user" as const, content, timestamp: Date.now() };
	await agent?.submit({ type: "write", entry: { ...entry, model: [message] } }, BACKGROUND_CONTEXT);
}

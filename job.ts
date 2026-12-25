// A background command as a Durable task: it runs the command once and reports its end to the conversation that started
// it, in the commit that ends the task, so an end is never reported twice. A task cut off by a restart never runs its
// command again: it may have had effects.

import type { Context } from "@earendil-works/pi-roam/v1";
import { inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { defineTask, type TaskRuntime } from "@earendil-works/pi-roam/v1/worker";
import { type Finish, type Moved, moved } from "./detachable.ts";
import { quoted, tailOf } from "./log.ts";
import { type End, epochMs } from "./own.ts";
import { backgroundPlugin } from "./plugin.ts";
import { ended } from "./tasks.ts";

/** The most output a report holds, from its end; the rest is in the log. */
const TAIL_BYTES = 4_000;

export type JobInput = {
	readonly command: string;
	readonly cwd: string;
	readonly log: string;
	/** Seconds. */
	readonly timeout?: number;
	/** A command moved here while it ran: its key in `moved`. Nothing is started for it. */
	readonly moved?: string;
};

export type JobState = { phase: "run" };

type JobRuntime = TaskRuntime<JobInput, JobState, null, object>;

const COMPLETED = { status: "terminal", outcome: { status: "completed", result: null } } as const;

export const Job = defineTask<JobInput, JobState, null>({
	name: backgroundPlugin.id("job"),
	version: 1,
	initial: () => ({ phase: "run" }),
	phases: {
		run: async (task, runtime, context) => {
			const { command, log } = task.input;
			const finish = await finished(task.input, runtime, context);
			const end = endOf(finish, runtime.now());
			let tail: string;
			try {
				const env = await runtime.env(context);
				tail = env === undefined ? "" : await tailOf(env, log, context, TAIL_BYTES);
			} catch (error) {
				runtime.signal.throwIfAborted();
				tail = `(the log can't be read: ${error instanceof Error ? error.message : String(error)})`;
			}
			const text = [
				`Background command ${runtime.taskId} ${wordsOf(finish)}.`,
				`Command: ${command}`,
				`Log: ${log}`,
				tail === "" ? "It printed nothing." : `End of its output:\n${tail}`,
			].join("\n");
			const conversation = (await runtime.conversation(runtime.conversationId, context))!;
			return runtime.commit(async (tx) => {
				await ended(tx, runtime.taskId, end);
				await conversation.admit(tx, {
					...inputDraft({ kind: "plugin", plugin: backgroundPlugin.name, name: "Background command" }, text, []),
					whenBusy: "steer",
				});
				return COMPLETED;
			}, context);
		},
	},
	// `task_stop` or the pane stopped it: they tell the agent themselves.
	abort: (_task, runtime, context) =>
		runtime.commit(async (tx) => {
			await ended(tx, runtime.taskId, { how: "stopped", at: epochMs(runtime.now()) });
			return { status: "terminal", outcome: { status: "aborted" } };
		}, context),
});

/** Runs the command, or waits for the moved one; rejects only when this task is stopped or its worker closes. */
async function finished(input: JobInput, runtime: JobRuntime, context: Context): Promise<Finish> {
	const running = input.moved === undefined ? undefined : moved.get(input.moved);
	if ((await runtime.memo<boolean>("started", context)) === true || (input.moved !== undefined && !running))
		return { how: "unknown" };
	await runtime.memo("started", true, context);
	if (running === undefined) return run(input, runtime, context);
	moved.delete(input.moved!);
	return follow(running, runtime);
}

/** Waits for a command that was moved here; it ends with this task. */
async function follow({ finish, cancel }: Moved, runtime: JobRuntime): Promise<Finish> {
	const { signal } = runtime;
	if (signal.aborted) cancel();
	signal.addEventListener("abort", cancel, { once: true });
	const how = await finish;
	signal.throwIfAborted();
	return how;
}

/** Runs the command, its output going to its log. */
async function run(input: JobInput, runtime: JobRuntime, context: Context): Promise<Finish> {
	const { command, cwd, log, timeout } = input;
	const env = await runtime.env(context);
	if (env === undefined) return { how: "failed", why: "the session works in no folder" };
	const result = await env.exec(
		`exec >${quoted(log)} 2>&1\n${command}`,
		{ cwd, inheritEnv: true, ...(timeout === undefined ? {} : { timeout }) },
		context,
	);
	if (result.ok) return { how: "exited", code: result.value.exitCode };
	// Stopped, or this worker is closing: the abort handler or the next worker says so.
	runtime.signal.throwIfAborted();
	context.abortSignal?.throwIfAborted();
	if (result.error.code === "timeout") return { how: "timeout", seconds: timeout! };
	return { how: "failed", why: result.error.message };
}

function endOf(finish: Finish, now: number): End {
	const at = epochMs(now);
	return finish.how === "exited" ? { how: "exited", at, code: finish.code } : { how: finish.how, at };
}

function wordsOf(finish: Finish): string {
	switch (finish.how) {
		case "exited":
			return `ended with exit code ${finish.code}`;
		case "timeout":
			return `was stopped after its timeout of ${finish.seconds} seconds`;
		case "failed":
			return `failed: ${finish.why}`;
		case "unknown":
			return "was interrupted by a restart of Pi: its result is unknown and it was not run again";
	}
}

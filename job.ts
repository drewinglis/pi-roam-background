// A background command as a Durable task: it runs the command once and reports its end to the conversation that started
// it, in the commit that ends the task, so an end is never reported twice. A task cut off by a restart never runs its
// command again: it may have had effects.

import type { Context } from "@earendil-works/pi-roam/v1";
import { inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { defineTask, type ExecutionEnv, type TaskRuntime } from "@earendil-works/pi-roam/v1/worker";
import { type Moved, moved } from "./detachable.ts";
import { backgroundPlugin } from "./plugin.ts";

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
			const started = await runtime.memo<boolean>("started", context);
			let ended: string;
			let tail = "";
			const running = task.input.moved === undefined ? undefined : moved.get(task.input.moved);
			if (started === true || (task.input.moved !== undefined && running === undefined)) {
				ended = "was interrupted by a restart of Pi: its result is unknown and it was not run again";
			} else {
				await runtime.memo("started", true, context);
				ended = running === undefined ? await run(task.input, runtime, context) : await follow(running, runtime);
				if (task.input.moved !== undefined) moved.delete(task.input.moved);
			}
			try {
				tail = await tailOf(await runtime.env(context), log, context);
			} catch (error) {
				runtime.signal.throwIfAborted();
				tail = `(the log can't be read: ${error instanceof Error ? error.message : String(error)})`;
			}
			const text = [
				`Background command ${runtime.taskId} ${ended}.`,
				`Command: ${command}`,
				`Log: ${log}`,
				tail === "" ? "It printed nothing." : `End of its output:\n${tail}`,
			].join("\n");
			const conversation = (await runtime.conversation(runtime.conversationId, context))!;
			return runtime.commit(async (tx) => {
				await conversation.admit(tx, {
					...inputDraft({ kind: "plugin", plugin: backgroundPlugin.name, name: "Background command" }, text, []),
					whenBusy: "steer",
				});
				return COMPLETED;
			}, context);
		},
	},
	// Only `task_stop` aborts a job, and it answers the agent itself.
	abort: (_task, runtime, context) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

/** Waits for a command that was moved here; it ends with this task. */
async function follow({ ended, cancel }: Moved, runtime: JobRuntime): Promise<string> {
	const { signal } = runtime;
	if (signal.aborted) cancel();
	signal.addEventListener("abort", cancel, { once: true });
	const words = await ended;
	signal.throwIfAborted();
	return words;
}

/** Runs the command, its output going to its log; how it ended, in words. */
async function run(input: JobInput, runtime: JobRuntime, context: Context): Promise<string> {
	const { command, cwd, log, timeout } = input;
	const env = await runtime.env(context);
	if (env === undefined) return "did not start: the session works in no folder";
	const result = await env.exec(
		`exec >${quoted(log)} 2>&1\n${command}`,
		{ cwd, inheritEnv: true, ...(timeout === undefined ? {} : { timeout }) },
		context,
	);
	if (result.ok) return `ended with exit code ${result.value.exitCode}`;
	// Stopped, or this worker is closing: the abort handler or the next worker says so.
	runtime.signal.throwIfAborted();
	context.abortSignal?.throwIfAborted();
	if (result.error.code === "timeout") return `was stopped after its timeout of ${timeout} seconds`;
	return `failed: ${result.error.message}`;
}

async function tailOf(env: ExecutionEnv | undefined, log: string, context: Context): Promise<string> {
	if (env === undefined) return "";
	let text = "";
	const result = await env.exec(
		`tail -c ${TAIL_BYTES} ${quoted(log)}`,
		{
			inheritEnv: true,
			onOutput: (chunk) => {
				text += chunk;
			},
		},
		context,
	);
	if (!result.ok) throw result.error;
	if (result.value.exitCode !== 0) throw new Error(text.trim());
	return text.trimEnd();
}

function quoted(path: string): string {
	return `'${path.replaceAll("'", "'\\''")}'`;
}

/** Makes an empty log on the machine the command will run on. */
export async function makeLog(env: ExecutionEnv, context: Context): Promise<string> {
	let text = "";
	const result = await env.exec(
		// biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's expansion
		'mktemp "${TMPDIR:-/tmp}/pi-background-XXXXXX"',
		{
			inheritEnv: true,
			onOutput: (chunk) => {
				text += chunk;
			},
		},
		context,
	);
	if (!result.ok) throw result.error;
	if (result.value.exitCode !== 0) throw new Error(`no log for the command: ${text.trim()}`);
	return text.trim();
}

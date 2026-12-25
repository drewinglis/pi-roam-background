// A session's worker: `bash` with `run_in_background`, and `task_stop`.
// Always-installed extensions come before the kinds', and the first extension with a tool name keeps it, so this `bash`
// is offered instead of the coding tools'. Without the plugin theirs is offered again. A call without
// `run_in_background` runs Durable's own tool.

import {
	bool,
	type Context,
	contribute,
	defineFacet,
	described,
	forbidden,
	int,
	num,
	obj,
	opt,
	str,
	uuidv7,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { CodingToolsKind } from "@earendil-works/pi-roam/v1/tools";
import {
	createCodingTools,
	defineExtension,
	type TaskId,
	type ToolExecutionApi,
	type ToolRegistration,
} from "@earendil-works/pi-roam/v1/worker";
import {
	defineTool,
	HarnessPlugins,
	type HeldThing,
	HeldThings,
	SessionHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { detachable, moved } from "./detachable.ts";
import { serveForeground } from "./foreground.ts";
import { Job, type JobInput } from "./job.ts";
import { makeLog } from "./log.ts";
import { epochMs } from "./own.ts";
import { backgroundPlugin } from "./plugin.ts";
import { serveTasks, started } from "./tasks.ts";

// Cast: the coding tools are typed as one union, whose arguments no single call satisfies.
const builtIn = createCodingTools().tools!.find((tool) => tool.name === "bash") as unknown as ToolRegistration;

export default defineFacet((host) => {
	const wait = serveForeground(host);
	serveTasks(host);
	contribute(host, backgroundPlugin.id("tools"), (self) => {
		const held = self.registry(HeldThings);
		const harness = self.registry(SessionHarness);

		/** Starts `input`'s job, in the session's list from the same commit on. */
		const start = async (input: JobInput, api: ToolExecutionApi, context: Context): Promise<TaskId> => {
			const conversation = conversationKey(api.conversationId);
			const machine = (await harness.value!.location(conversation, context))?.machine ?? null;
			const { command, cwd, log } = input;
			return api.commit(async (tx) => {
				const id = await tx.createTask(Job, input, {
					ownership: { kind: "conversation" },
					conversationId: api.conversationId,
					background: true,
				});
				await started(tx, {
					id: Number(id),
					conversation,
					command,
					machine,
					cwd,
					log,
					startedAt: epochMs(api.now()),
				});
				return id;
			}, context);
		};

		/** Refuses a call where the coding tools in effect don't give the agents `bash`. */
		const checkGiven = () => {
			const nearest = held.value?.things.get(CodingToolsKind.name)?.at(-1) as
				| HeldThing<typeof CodingToolsKind>
				| undefined;
			const use = nearest === undefined ? undefined : withTicks(nearest.ref, "use");
			if (use === undefined) throw forbidden("background: bash is not given here");
			if (use.disabled.value.includes("bash")) throw forbidden("background: bash is switched off here");
		};

		/** Runs an ordinary command; a person may move it to the background meanwhile. */
		const foreground = async (
			args: { command: string; timeout?: number },
			api: ToolExecutionApi,
			context: Context,
		) => {
			// A script reads its command's result: it can't go on without it.
			if (api.env === undefined || api.callId.includes("/")) return builtIn.execute(args, api, context);
			const running = detachable(builtIn, args, api, context);
			let move = () => {};
			const asked = new Promise<"move">((resolve) => {
				move = () => resolve("move");
			});
			const over = wait({ conversation: conversationKey(api.conversationId), command: args.command, move });
			try {
				const first = await Promise.race([running.result, asked]);
				if (first !== "move") return first;
			} finally {
				over();
			}
			const log = await makeLog(api.env, context);
			const soFar = api.retainedOutput().text;
			const key = uuidv7();
			moved.set(key, running.detach(log));
			let id: TaskId;
			try {
				id = await start({ command: args.command, cwd: api.env.cwd, log, moved: key }, api, context);
			} catch (error) {
				moved.delete(key);
				running.cancel();
				throw error;
			}
			const text =
				`The user moved this command to the background, where it goes on as task ${id}. Output: ${log}\n` +
				`You will be told when it ends: go on with other work or end your turn. Its output so far:\n${soFar}`;
			return {
				output: [{ type: "text" as const, text }],
				structuredOutput: { output: text, truncated: false, fullOutputPath: log, exitCode: 0 },
			};
		};

		const bash = defineTool({
			name: "bash",
			direct: true,
			description:
				`${builtIn.description} Set run_in_background to true for a command that takes more than a minute or two: ` +
				"the call answers at once with a task id and a log file, and a message with the exit code and the end of " +
				"the output reaches you when the command ends, also after your turn. Then go on with other work or end " +
				"your turn: never sleep or poll for it.",
			parameters: obj(
				{
					command: described(str(), "Bash command to execute"),
					timeout: opt(described(num(), "Timeout in seconds (optional, no default timeout)")),
					run_in_background: opt(described(bool(), "Run it in the background; you are told when it ends")),
				},
				{ open: true },
			),
			structuredOutputSchema: builtIn.structuredOutputSchema!,
			outputLimits: builtIn.outputLimits!,
			execute: async ({ command, timeout, run_in_background }, api, context) => {
				checkGiven();
				const limit = timeout === undefined ? {} : { timeout };
				if (run_in_background !== true) return foreground({ command, ...limit }, api, context);
				if (timeout !== undefined && !(Number.isFinite(timeout) && timeout > 0))
					throw new Error("Invalid timeout: must be a finite number of seconds");
				if (api.env === undefined) throw new Error("bash needs a folder to work in");
				const log = await makeLog(api.env, context);
				const input: JobInput = { command, cwd: api.env.cwd, log, ...limit };
				const id = await start(input, api, context);
				const text = `Running in the background as task ${id}. Output: ${log}\nYou will be told when it ends.`;
				return {
					output: [{ type: "text", text }],
					structuredOutput: { output: text, truncated: false, fullOutputPath: log, exitCode: 0 },
				};
			},
		});

		const stop = defineTool({
			name: "task_stop",
			direct: true,
			description: "Stops a command started by bash with run_in_background.",
			parameters: obj({ task_id: described(int(), "The task id the bash call answered") }),
			execute: async ({ task_id }, api, context) => {
				const id = task_id as unknown as TaskId;
				const task = await api.getTask(id, context);
				if (task === undefined || task.kind !== Job.definition.name || task.conversationId !== api.conversationId)
					throw new Error(`You have no background command ${task_id}`);
				const marked = (await harness.value!.durable.abortTask(id, context)) === "marked";
				if (marked) await api.waitForTask(id, context);
				const text = marked ? `Stopped background command ${task_id}.` : `Command ${task_id} had already ended.`;
				return { output: [{ type: "text", text }] };
			},
		});

		self.contribute(HarnessPlugins, [
			defineExtension({ name: backgroundPlugin.id("tools"), tools: [bash, stop], tasks: [Job] }),
		]);
	});
});

// An ordinary bash call that can leave its tool call while it runs. It runs Durable's own tool under a context of its
// own, which ends with the call's until the command is moved. From then on its output goes to a log file, and a `Job`
// waits for it (`moved`).

import { BACKGROUND_CONTEXT, type Context, withCancel } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv, ToolExecutionApi, ToolRegistration } from "@earendil-works/pi-roam/v1/worker";

type Result = Awaited<ReturnType<ToolRegistration["execute"]>>;

/** How a command came to its end. */
export type Finish =
	| { readonly how: "exited"; readonly code: number }
	| { readonly how: "timeout"; readonly seconds: number }
	| { readonly how: "failed"; readonly why: string }
	| { readonly how: "unknown" };

/** A moved command, as its job waits for it. */
export type Moved = {
	/** How it ended, once its log is whole. */
	readonly finish: Promise<Finish>;
	readonly cancel: () => void;
};

/** The moved commands whose jobs have not taken them yet, by the key in the job's input. */
export const moved = new Map<string, Moved>();

export type Detachable = {
	/** The call's own result; it never settles once the command was moved. */
	readonly result: Promise<Result>;
	/** Moves the command: what comes from now on goes to `log`, after what came before. */
	readonly detach: (log: string) => Moved;
	readonly cancel: () => void;
};

export function detachable(
	tool: ToolRegistration,
	args: { readonly command: string; readonly timeout?: number },
	api: ToolExecutionApi,
	context: Context,
): Detachable {
	const env = api.env;
	const own = withCancel(BACKGROUND_CONTEXT);
	const signal = context.abortSignal;
	const abort = () => own.cancel();
	if (signal?.aborted === true) abort();
	signal?.addEventListener("abort", abort, { once: true });

	let log: Log | undefined;
	const detachableApi = new Proxy(api, {
		get(target, name) {
			if (log !== undefined) {
				const to = log;
				if (name === "output")
					return (chunk: string | Uint8Array, skipped?: { bytes: number }) => {
						if (skipped !== undefined && skipped.bytes > 0) to.append(`\n[${skipped.bytes} bytes left out]\n`);
						to.append(chunk);
					};
				// The call is over: nothing more is said or kept through it.
				if (name === "diagnostic") return () => {};
				if (name === "retainedOutput") return () => ({ text: "", truncated: false });
			}
			const value = Reflect.get(target, name, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	const run = Promise.resolve(tool.execute(args, detachableApi, own.context));
	const result = new Promise<Result>((resolve, reject) => {
		const settle = (done: () => void) => () => {
			signal?.removeEventListener("abort", abort);
			if (log === undefined) done();
		};
		run.then(
			(value) => settle(() => resolve(value))(),
			(error) => settle(() => reject(error))(),
		);
	});
	return {
		result,
		cancel: own.cancel,
		detach: (path) => {
			signal?.removeEventListener("abort", abort);
			const kept = api.retainedOutput();
			const to = new Log(env!, path);
			if (kept.truncated) to.append("[earlier output left out]\n");
			to.append(kept.text);
			log = to;
			const finish = run.then(exitOf, (error: unknown): Finish => {
				const why = error instanceof Error ? error.message : String(error);
				return /^Command timed out/.test(why) ? { how: "timeout", seconds: args.timeout! } : { how: "failed", why };
			});
			const logged = finish.then(async (how) => {
				await to.written();
				return how;
			});
			return { finish: logged, cancel: own.cancel };
		},
	};
}

function exitOf(result: Result): Finish {
	const value = "structuredOutput" in result ? result.structuredOutput : undefined;
	return { how: "exited", code: (value as { readonly exitCode: number }).exitCode };
}

/** A log written in order, what comes during a write going with the next. */
class Log {
	readonly #env: ExecutionEnv;
	readonly #path: string;
	#pending: Uint8Array[] = [];
	#writing: Promise<void> | undefined;

	constructor(env: ExecutionEnv, path: string) {
		this.#env = env;
		this.#path = path;
	}

	append(chunk: string | Uint8Array): void {
		if (chunk.length === 0) return;
		// Copied: the caller may reuse its buffer.
		this.#pending.push(typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk.slice());
		this.#writing ??= this.#write().finally(() => {
			this.#writing = undefined;
		});
	}

	async #write(): Promise<void> {
		while (this.#pending.length > 0) {
			const batch = Buffer.concat(this.#pending);
			this.#pending = [];
			const result = await this.#env.appendFile(this.#path, batch, BACKGROUND_CONTEXT);
			if (!result.ok)
				console.error(`background: ${this.#path} misses ${batch.length} bytes: ${result.error.message}`);
		}
	}

	async written(): Promise<void> {
		await this.#writing;
	}
}

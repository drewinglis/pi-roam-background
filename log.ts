// The log files background commands print to, on the machine they run on.

import type { Context } from "@earendil-works/pi-roam/v1";
import type { ExecutionEnv } from "@earendil-works/pi-roam/v1/worker";

/** The end of log `log`, at most `bytes`; rejects when it can't be read. */
export async function tailOf(env: ExecutionEnv, log: string, context: Context, bytes: number): Promise<string> {
	const { text, exitCode } = await run(env, `tail -c ${bytes} ${quoted(log)}`, context);
	if (exitCode !== 0) throw new Error(text.trim());
	return text.trimEnd();
}

/** Makes an empty log on the machine the command will run on. */
export async function makeLog(env: ExecutionEnv, context: Context): Promise<string> {
	// biome-ignore lint/suspicious/noTemplateCurlyInString: the shell's expansion
	const { text, exitCode } = await run(env, 'mktemp "${TMPDIR:-/tmp}/pi-background-XXXXXX"', context);
	if (exitCode !== 0) throw new Error(`no log for the command: ${text.trim()}`);
	return text.trim();
}

/** `path` as one word of a shell command. */
export function quoted(path: string): string {
	return `'${path.replaceAll("'", "'\\''")}'`;
}

async function run(env: ExecutionEnv, command: string, context: Context) {
	let text = "";
	const result = await env.exec(
		command,
		{
			inheritEnv: true,
			onOutput: (chunk) => {
				text += chunk;
			},
		},
		context,
	);
	if (!result.ok) throw result.error;
	return { text, exitCode: result.value.exitCode };
}

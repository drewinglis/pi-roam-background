// The plugin's own names, which its facets share: what a page sees of a session's commands. No public API.

import {
	arr,
	EpochMs,
	int,
	lit,
	method,
	nul,
	obj,
	oneOf,
	Session,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { backgroundPlugin } from "./plugin.ts";

/**
 * The commands conversation `conversation`'s agent waits for now, on its session's worker. `moveAll` moves them to the
 * background: the agent goes on at once, and is told when each ends. Its ticks are named like the agent thing's
 * (`admitBySessionAccess`): who may send to the agent may move its commands.
 */
export const Foreground = backgroundPlugin.remote("foreground", {
	version: 1,
	params: { session: SessionId, conversation: ConversationKey },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: { commands: arr(str()) },
	methods: { moveAll: method(obj({})) },
	ticks: { read: { gives: ["commands"] }, send: { gives: ["read", "moveAll"] } },
});

/** How a background command ended: `unknown`, cut off by a restart of Pi. */
export const End = union([
	obj({ how: lit("exited"), at: EpochMs, code: int() }),
	obj({ how: oneOf("timeout", "failed", "stopped", "unknown"), at: EpochMs }),
]);

/** How a background command ended (see `End`). */
export type End = Static<typeof End>;

/** `now` as the wire has it. */
export function epochMs(now: number): EpochMs {
	return now as EpochMs;
}

/** A background command: `id` its task's, `end` `null` while it runs. */
export const BackgroundTask = obj({
	id: int(),
	conversation: ConversationKey,
	command: str(),
	machine: union([MachineId, nul()]),
	cwd: str(),
	log: str(),
	startedAt: EpochMs,
	end: union([End, nul()]),
});

/** A background command (see `BackgroundTask`). */
export type BackgroundTask = Static<typeof BackgroundTask>;

/**
 * Session `session`'s background commands, the oldest first, on its worker. `output` answers the end of what one has
 * printed; `stop` stops one and leaves its agent a note. Its ticks are named like the agent thing's.
 */
export const Tasks = backgroundPlugin.remote("tasks", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: { tasks: arr(BackgroundTask) },
	methods: { output: method(obj({ id: int() }), str()), stop: method(obj({ id: int() })) },
	ticks: { read: { gives: ["tasks", "output"] }, send: { gives: ["read", "stop"] } },
});

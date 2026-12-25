// What a page sees of a conversation's foreground commands: the ones it may move to the background.

import { arr, method, obj, Session, SessionId, str } from "@earendil-works/pi-roam/v1";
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

// The commands the agents of a session wait for now, on its worker: `Calls` keeps them for the bash tool, `Foreground`
// shows a page those of one conversation.

import { arr, ChordError, type FacetHost, obj, type PiRoamPrincipal, str } from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { admitBySessionAccess } from "@earendil-works/pi-roam/v1/worker";
import { Foreground } from "./own.ts";
import { backgroundPlugin } from "./plugin.ts";

const Call = obj({ id: str(), conversation: ConversationKey, command: str() });

const Calls = backgroundPlugin.local("calls", { version: 1, params: {}, members: { list: arr(Call) } });

type Waiting = { readonly conversation: ConversationKey; readonly command: string; readonly move: () => void };

/** The bash tool's side: says that an agent waits for a command, until the answer is called. */
export type Wait = (call: Waiting) => () => void;

export function serveForeground(host: FacetHost<PiRoamPrincipal>): Wait {
	const waiting = new Map<string, Waiting>();
	const listed = () => [...waiting].map(([id, { conversation, command }]) => ({ id, conversation, command }));
	let changed = () => {};
	let next = 0;
	host.serve(Calls, (_params, self) => {
		const list = self.writable(listed());
		changed = () => {
			try {
				list.set(listed());
			} catch (error) {
				// The plugin was removed or turned off: no page sees the list any more, and the command goes on without it.
				if (!(error instanceof ChordError && error.code === "released")) throw error;
			}
		};
		return { list: self.derive([list], ([calls]) => calls) };
	});
	host.serve(
		Foreground,
		({ conversation }, _principal, _admitted, self) => {
			const { list } = self.get(Calls, {});
			return {
				commands: () =>
					self.derive([list], ([calls]) =>
						calls.filter((call) => call.conversation === conversation).map(({ command }) => command),
					),
				moveAll: async () => {
					for (const call of waiting.values()) if (call.conversation === conversation) call.move();
					return null;
				},
			};
		},
		{ admit: admitBySessionAccess(Foreground) },
	);
	return (call) => {
		const id = String(next++);
		waiting.set(id, call);
		changed();
		return () => {
			waiting.delete(id);
			changed();
		};
	};
}

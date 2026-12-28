// The page: the Background tasks pane, the running ones in the widget tray, and Move to background, beside the composer's
// Stop and in the command menu, while the agent waits for a command.

import { Button } from "@earendil-works/elanor-react";
import { defineFacet, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	ArrowDownwardIcon,
	type Command,
	command,
	ErrorLine,
	TaskAltIcon,
	useAction,
	useCommand,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	type ComposerButtonProps,
	composerPart,
	SessionParts,
	type SideCommandsProps,
	sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { Widgets } from "pi-roam-widgets/contract.web";
import { useEffect, useState } from "react";
import { TasksPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { Foreground } from "./own.ts";
import { backgroundPlugin } from "./plugin.ts";
import { TasksPaneView, taskRoute } from "./tasks-pane.tsx";
import { RunningWidget } from "./widget.tsx";

/** How long a command runs before the button shows: most end sooner, and it would only flicker. */
const SHOW_AFTER_MS = 2_000;

const MoveToBackground: Command = {
	id: backgroundPlugin.id("move"),
	title: messages.message("move"),
	icon: ArrowDownwardIcon,
};

const OpenTasks: Command = {
	id: backgroundPlugin.id("open"),
	title: messages.message("open"),
	icon: TaskAltIcon,
};

export default defineFacet((_host, self) => {
	command(self, MoveToBackground);
	command(self, OpenTasks);
	self.contribute(SessionParts, [
		sidePart({
			token: TasksPane,
			title: messages.message("title"),
			icon: TaskAltIcon,
			component: TasksPaneView,
			route: taskRoute,
			commands: TasksCommands,
		}),
	]);
	self.contribute(Widgets, [
		{
			part: backgroundPlugin.id("running"),
			title: messages.message("title"),
			icon: TaskAltIcon,
			order: 20,
			component: RunningWidget,
		},
	]);
	composerPart(self, { slot: "controls", part: backgroundPlugin.id("move-button"), component: MoveButton });
	self.contribute(Translations, messages.translations);
});

function TasksCommands({ open }: SideCommandsProps<number | undefined>) {
	useCommand(OpenTasks, () => open());
	return null;
}

export function MoveButton({ where: { session, conversation } }: ComposerButtonProps) {
	if (session === undefined || conversation === undefined) return null;
	return <WhileBusy conversation={conversation} session={session} />;
}

// Constants: a hold is taken again when what it reads is another object.
const AGENT_READ = ["conversations"] as const;
const FOREGROUND_READ = ["commands"] as const;

type Where = { readonly session: SessionId; readonly conversation: ConversationKey };

/** Asks the session's worker only while the conversation runs, so an idle session's worker may stop. */
function WhileBusy({ session, conversation }: Where) {
	const hold = useSessionAgent(session, AGENT_READ);
	if (hold.kind !== "ready") return null;
	const run = hold.held.data.conversations.rows.find((row) => row.conversation === conversation)?.run;
	return run?.kind === "busy" ? <Move conversation={conversation} session={session} /> : null;
}

function Move({ session, conversation }: Where) {
	const { t } = useMessages(messages);
	const hold = useHeld(Foreground, { session, conversation }, FOREGROUND_READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	const send = held?.can.send;
	const commands = held?.data.commands ?? [];
	const move =
		send === undefined || commands.length === 0 ? undefined : () => action.run((ctx) => send.moveAll({}, ctx));
	useCommand(MoveToBackground, move);
	const lasting = useLasting(move !== undefined);
	if (move === undefined || !lasting) return null;
	return (
		<>
			<Button hierarchy="tertiary" onClick={move} pending={action.pending} title={commands.join("\n")}>
				{t("move")}
			</Button>
			<ErrorLine text={action.error} />
		</>
	);
}

/** Whether `on` has held for `SHOW_AFTER_MS`. */
function useLasting(on: boolean): boolean {
	const [lasting, setLasting] = useState(false);
	useEffect(() => {
		if (!on) return;
		const timer = setTimeout(() => setLasting(true), SHOW_AFTER_MS);
		return () => {
			clearTimeout(timer);
			setLasting(false);
		};
	}, [on]);
	return lasting;
}

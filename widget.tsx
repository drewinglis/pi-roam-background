// The session's background commands that run now, a card in the widget tray (pi-roam-widgets). A press on one opens its
// output in the Background tasks pane.

import { ErrorLine, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import type { WidgetProps } from "pi-roam-widgets/contract.web";
import { TasksPane } from "./contract.web.ts";
import { Tasks } from "./own.ts";
import { Lasted } from "./tasks-pane.tsx";
import styles from "./widget.module.css";

const READ = ["tasks"] as const;

/** Reads the session's worker, which the chat beside the tray keeps up anyway. */
export function RunningWidget({ session }: WidgetProps) {
	const side = useSessionSide();
	const hold = useHeld(Tasks, { session }, READ);
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind !== "ready") return null;
	const running = hold.held.data.tasks.filter(({ end }) => end === null).toReversed();
	if (running.length === 0) return null;
	return (
		<ul className={styles.list}>
			{running.map((task) => (
				<li key={task.id}>
					<button
						className={styles.task}
						onClick={() => side?.open(TasksPane, task.id)}
						title={task.command}
						type="button"
					>
						<span className={styles.command}>{task.command}</span>
						<span className={styles.lasted}>
							<Lasted task={task} />
						</span>
					</button>
				</li>
			))}
		</ul>
	);
}

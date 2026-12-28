// The Background tasks pane, beside a session's conversation: its commands, the newest first, each opening to the end of
// its output, read again every two seconds while it runs.

import { Button, EmptyState, Text } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
	type Access,
	ErrorLine,
	ExpandLessIcon,
	ExpandMoreIcon,
	NotAvailable,
	type RouteShape,
	useAction,
	useHeld,
	useMessages,
	type ViewRoute,
} from "@earendil-works/pi-roam/v1/web";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { messages } from "./messages.ts";
import { type BackgroundTask, Tasks } from "./own.ts";
import styles from "./tasks-pane.module.css";

const OUTPUT_EVERY_MS = 2_000;

const READ = ["tasks"] as const;

type Reader = Access<typeof Tasks, "read">;
type Sender = Access<typeof Tasks, "send">;

/** The open task's id, as the pane's address has it. */
export const taskRoute: RouteShape<number | undefined> = {
	parse: ([id, ...rest]) => {
		if (id === undefined) return { value: undefined, inner: [] };
		return rest.length === 0 && /^\d+$/.test(id) ? { value: Number(id), inner: [] } : undefined;
	},
	format: (id) => (id === undefined ? [] : [String(id)]),
};

export function TasksPaneView({ session, route }: SidePartProps<number | undefined>) {
	return <TaskList key={session} route={route} session={session} />;
}

function TaskList({
	session,
	route: { value: opened, replace },
}: {
	readonly session: SessionId;
	readonly route: ViewRoute<number | undefined>;
}) {
	const { t } = useMessages(messages);
	const hold = useHeld(Tasks, { session }, READ);
	if (hold.kind === "loading") return <Text className={styles.note}>{t("loading")}</Text>;
	if (hold.kind === "unavailable") return <NotAvailable />;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	const { tasks } = hold.held.data;
	const { read, send } = hold.held.can;
	if (tasks.length === 0 || read === undefined)
		return (
			<div className={styles.empty}>
				<EmptyState.Root>
					<EmptyState.Body>
						<EmptyState.Copy>
							<EmptyState.Title level={3}>{t("empty")}</EmptyState.Title>
							<EmptyState.Description>{t("emptyLine")}</EmptyState.Description>
						</EmptyState.Copy>
					</EmptyState.Body>
				</EmptyState.Root>
			</div>
		);
	return (
		<ul aria-label={t("title")} className={styles.list}>
			{tasks.toReversed().map((task) => (
				<TaskRow
					key={task.id}
					onToggle={() => replace(opened === task.id ? undefined : task.id)}
					open={opened === task.id}
					read={read}
					send={send}
					task={task}
				/>
			))}
		</ul>
	);
}

function TaskRow({
	task,
	open,
	onToggle,
	read,
	send,
}: {
	readonly task: BackgroundTask;
	readonly open: boolean;
	readonly onToggle: () => void;
	readonly read: Reader;
	readonly send: Sender | undefined;
}) {
	const { t } = useMessages(messages);
	const stop = useAction();
	const output = useId();
	const { end } = task;
	const bad = end !== null && (end.how === "exited" ? end.code !== 0 : end.how !== "stopped");
	return (
		<li className={styles.task}>
			<div className={styles.head}>
				<button
					aria-controls={open ? output : undefined}
					aria-expanded={open}
					className={styles.toggle}
					onClick={onToggle}
					type="button"
				>
					<span aria-hidden className={styles.chevron}>
						{open ? <ExpandLessIcon /> : <ExpandMoreIcon />}
					</span>
					<span className={styles.words}>
						<span className={styles.command}>{task.command}</span>
						<span className={styles.state} data-state={end === null ? "running" : bad ? "bad" : "good"}>
							{end === null ? t("running") : end.how === "exited" ? t("exited", end.code) : t(end.how)}
							{" · "}
							<Lasted task={task} />
						</span>
					</span>
				</button>
				{end === null && send !== undefined ? (
					<Button
						hierarchy="tertiary"
						onClick={() => stop.run((ctx) => send.stop({ id: task.id }, ctx))}
						pending={stop.pending}
					>
						{t("stop")}
					</Button>
				) : null}
			</div>
			<ErrorLine text={stop.error} />
			{open ? <Output id={output} read={read} running={end === null} task={task.id} /> : null}
		</li>
	);
}

/** How long a command ran, or has run so far. */
export function Lasted({ task: { startedAt, end } }: { readonly task: BackgroundTask }) {
	const { t } = useMessages(messages);
	const [now, setNow] = useState(Date.now);
	const running = end === null;
	useEffect(() => {
		if (!running) return;
		const timer = setInterval(() => setNow(Date.now()), 1_000);
		return () => clearInterval(timer);
	}, [running]);
	// Never below 0: the worker's clock and the page's may differ.
	return t("lasted", Math.max(0, Math.floor(((end?.at ?? now) - startedAt) / 1_000)));
}

function Output({
	id,
	task,
	running,
	read,
}: {
	readonly id: string;
	readonly task: number;
	readonly running: boolean;
	readonly read: Reader;
}) {
	const { t } = useMessages(messages);
	const { overlap, error } = useAction();
	const [text, setText] = useState<string>();
	useEffect(() => {
		let current = true;
		let timer: ReturnType<typeof setTimeout> | undefined;
		// The next read waits for the one before: a slow machine is never asked twice at once.
		const load = async () => {
			const answer = await overlap((ctx) => read.output({ id: task }, ctx));
			if (!current) return;
			if (answer.kind === "done") setText(answer.value);
			if (running) timer = setTimeout(load, OUTPUT_EVERY_MS);
		};
		void load();
		return () => {
			current = false;
			clearTimeout(timer);
		};
	}, [overlap, read, running, task]);
	return (
		<div id={id}>
			<ErrorLine text={error} />
			{text === undefined ? null : text === "" ? (
				<Text className={styles.note}>{running ? t("noOutput") : t("printedNothing")}</Text>
			) : (
				<Tail text={text} />
			)}
		</div>
	);
}

/** `text`, kept at its end as it grows, unless the reader scrolled up. */
function Tail({ text }: { readonly text: string }) {
	const element = useRef<HTMLPreElement>(null);
	const atEnd = useRef(true);
	useLayoutEffect(() => {
		// `text` moves the end: read so the effect depends on it.
		void text;
		if (atEnd.current && element.current !== null) element.current.scrollTop = element.current.scrollHeight;
	}, [text]);
	return (
		<pre
			className={styles.output}
			onScroll={({ currentTarget: at }) => {
				atEnd.current = at.scrollHeight - at.scrollTop - at.clientHeight < 8;
			}}
			ref={element}
		>
			{text}
		</pre>
	);
}

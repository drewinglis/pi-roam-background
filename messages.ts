// The plugin's texts people read.

import { backgroundPlugin } from "./plugin.ts";

/** Seconds as "45s", "3m 05s", "2h 04m". */
function lasting(seconds: number): string {
	const two = (n: number) => String(n).padStart(2, "0");
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ${two(seconds % 60)}s`;
	return `${Math.floor(minutes / 60)}h ${two(minutes % 60)}m`;
}

export const messages = backgroundPlugin.messages({
	en: {
		move: "Move to background",
		title: "Background tasks",
		open: "Open background tasks",
		empty: "No background tasks",
		emptyLine: "Commands the agent runs in the background, and those you move there, show here.",
		loading: "Loading…",
		stop: "Stop",
		noOutput: "No output yet",
		printedNothing: "It printed nothing",
		running: "Running",
		exited: (code: number) => (code === 0 ? "Done" : `Exit ${code}`),
		timeout: "Timed out",
		failed: "Failed",
		stopped: "Stopped",
		unknown: "Interrupted",
		lasted: (seconds: number) => lasting(seconds),
	},
	de: {
		move: "In den Hintergrund",
		title: "Hintergrundaufgaben",
		open: "Hintergrundaufgaben öffnen",
		empty: "Keine Hintergrundaufgaben",
		emptyLine: "Befehle, die der Agent im Hintergrund ausführt oder die du dorthin verschiebst, stehen hier.",
		loading: "Lädt…",
		stop: "Stoppen",
		noOutput: "Noch keine Ausgabe",
		printedNothing: "Keine Ausgabe",
		running: "Läuft",
		exited: (code: number) => (code === 0 ? "Fertig" : `Exit ${code}`),
		timeout: "Zeitüberschreitung",
		failed: "Fehlgeschlagen",
		stopped: "Gestoppt",
		unknown: "Unterbrochen",
		lasted: (seconds: number) => lasting(seconds),
	},
});

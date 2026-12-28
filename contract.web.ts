// The plugin's web contract: the Background tasks pane's token, for a page part that opens it.

import { plugin } from "@earendil-works/pi-roam/v1/web";

/** The plugin's names on the page. */
const backgroundWeb = plugin("drewinglis.background");

/** The Background tasks pane, a side entry of a session's area, at the task (its id) whose output is open, if any. */
export const TasksPane = backgroundWeb.sidePart<number | undefined>("tasks");

# Background commands

A Pi Roam plugin (`drewinglis.background`) that gives the agents' `bash` tool a `run_in_background` parameter, as in
Claude Code. The call answers at once, you and the agent go on working in the session, and a message wakes the agent
when the command ends. You can also move a command to the background while it runs.

## For agents

- `bash({ command, timeout?, run_in_background: true })` answers a task id and a log file, which can be read while the
  command runs. There is no timeout unless one is given.
- When the command ends, a message brings its exit code and the last 4 KB of its output. It starts a run when the agent is
  idle, and joins the one under way at its next step when not.
- `task_stop({ task_id })` stops one. No message follows.

A person's Stop ends the agent's run, not its background commands.

## Move a running command to the background

Once the agent has waited two seconds for a `bash` command, **Move to background** shows in the message box beside Stop.
It is in the command menu (Cmd+K) at once, where you can give it a key. The command goes on in the same process. The agent
gets its output so far and goes on too, and is told when it ends. With several commands running, all of them move.

It needs Send on the session's agent. A command a script runs (code mode) can't be moved: the script needs its result.

## The Background tasks pane

**Background tasks** is in a session's "+" menu, beside Files and Terminals, and in the command menu. It lists the
session's background commands, its subagents' too, the newest first, with how each stands. A press opens the end of its
output (64 KB), read again every two seconds while it runs. **Stop** kills it and leaves its agent a note, which doesn't
wake it. The session keeps its last 50 commands, across restarts; a log the system has cleaned can't be shown.

## The widget tray

With [pi-roam-widgets](https://github.com/drewinglis/pi-roam-widgets) installed too, a card beside the chat lists the
session's commands that run in the background now, its subagents' too, the newest first, each with how long it has run.
A press on one opens its output in the Background tasks pane. The card goes once none runs.

Without the tray, everything else works. Pi Roam then notes once per page load that nothing serves
`drewinglis.widgets.widgets`, which is harmless.

## Install

```sh
pi-roam plugin install git:github.com/drewinglis/pi-roam-background
```

Sessions running at that moment keep the built-in `bash`, which ignores `run_in_background` and waits for the command,
until their worker next starts: after a few idle minutes, or a restart of Pi. New sessions have it at once.

Turn it off on the Plugins page, and Pi Roam's own `bash` is offered again.

## Limits

- **A restart loses a command's result.** The agent is told it is unknown, and the command is not run again. It may have
  finished, or in a hard crash still be running. Applying plugin changes does not interrupt commands.
- **Logs stay** in the machine's temporary folder (`pi-background-*`) until the system cleans it.
- **The coding tools' output limits** (`maxLines`, `maxBytes`) don't apply to this `bash`, which keeps the defaults. Their
  `bash` switch does: switched off, `bash` is still listed, but its calls are refused.
- **A line in the server's log** at each worker's start says the coding tools were `installed without tools other
  extensions own: bash`. That is this plugin taking its place.

## How it works

A session's harness gives a tool name to the first extension that brings it. This plugin's is always installed, before
the coding tools', so its `bash` is the one offered. Without `run_in_background` it runs Pi Roam's own tool. A background
command is a Durable task of the conversation, and its report is written in the commit that ends the task.

Every ordinary call runs under a cancellation of its own, tied to the call's until the command is moved. A moved command's
output then goes to a log file, and a task waits for it.

## Develop

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test
npm run test:page
```

`npm test` starts a real Pi Roam server with a scripted model, `npm run test:page` draws the button in jsdom.

On NixOS, npm's Biome binary doesn't run: set `BIOME_BINARY` to one from nixpkgs or Biome's static `musl` build.

## License

[MIT](LICENSE)

# ADR 0067 — Command runner: config-defined argv, never AI text

* Status: accepted (M76)
* Date: recorded at implementation

## Context

M76 (milestones/M76.md) closes the apply → test loop from the page: run the workspace's own commands with streamed output, "never executing arbitrary AI-provided commands". The M70 config schema reserved `commands_allow` with no consumer.

## Decision

1. The only argv source is the parsed `.vexel/config.toml`: a command is the flat `command_<name>` key group (argv, cwd, env, timeout, sandbox). The wire carries a NAME; the planner (core/command-runner.ts) looks it up exactly and re-validates shapes, so a hand-assembled config cannot smuggle an argv either.
2. `commands_allow` stays the executable gate: a definition whose argv[0] is not allowlisted is denied (none configured = deny-all) — the M70 key gets its consumer.
3. No shell, ever: `child_process.spawn` with `shell: false`, POSIX process groups (detached) for the tree kill, `taskkill /T /F` on Windows (the M57 precedent).
4. One engine, two transports (PAT-09): bridge `/v1/commands{,/run}` routes and the companion `commands.*` services share bridge/command-engine.ts over the same core planner; the companion adds the M70 trust gate, the M74 `exec` grant (target `command:<name>`) and the M75 audit rows.
5. The env is exactly the declared keys — nothing is inherited unless allowlisted (acceptance criterion 3).

## Consequences

- The M77 sandbox layer slots into the engine as an argv prefix + consent gate without changing the planner contract.
- The palette header action (not a mode — the recorded state.ts decision) and the save drawer share the picker module.

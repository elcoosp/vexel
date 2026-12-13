# ADR 0086 — Companion MCP client: the wire grammar in core, one manager in the companion, the M74 grant gate on every power flow

* Status: accepted (M97)
* Date: recorded at implementation

## Context

M97 (milestones/M97.md) connects "user-configured MCP servers (stdio and HTTP) from the companion" with "transport adapters, capability negotiation and timeouts", a "server config with per-server trust level and env from keychain refs", "process supervision" and "audit entries". The acceptance criteria: "Conformance with the MCP reference servers.", "A server cannot access capabilities beyond its grant.", "Crashing servers are restarted with backoff.". MCP is the emerging standard for exposing tools and data; supporting it avoids bespoke integrations. No new dependency is added — the protocol surface Vexel needs (initialize, tools/list, tools/call, ping) is a thin JSON-RPC 2.0 grammar Vexel can own.

## Decision

1. **The wire grammar is pure core; the transports are companion.** `core/mcp-client.ts` owns the JSON-RPC 2.0 builders, the fail-closed frame parser, the protocol-version negotiation table (fail-closed: an unsupported `protocolVersion` disconnects — never a guess), the tool-catalog parse and the risk labels. `companion/src/mcp.ts` owns the stdio transport (newline-delimited JSON over a spawned child process) and the HTTP transport (POST JSON-RPC to the configured URL). Zero new dependencies, node-safe core (the M1 environment bar).
2. **Server config is `vexel.mcp-server/v1`, fail-closed, refs-only.** A literal `env` map is a violation, never a coercion — values ride `envSecretRefs` (M86 keychain refs resolved at spawn time, so no secret ever sits in a config file). HTTP servers must be LOOPBACK (localhost / 127.0.0.1 / [::1]) — the AGENTS.md egress rule is enforced by the config parser AND re-checked before every fetch. The servers document `vexel.mcp-servers/v1` (mcp.json) loads per-entry: broken entries skip with a logged reason, a broken document refuses the mount.
3. **Spawned servers get a MINIMAL environment.** PATH/HOME plus the resolved keychain values only — the daemon's own environment never leaks into a server process (pinned by the leak fixture, which echoes the env NAMES it saw). Args ride the bounded config list (≤ 16 × 256 chars); secrets never ride argv.
4. **Power flows ride the M74 grant gate; reads ride the capability alone.** `mcp.status` / `mcp.disconnect` / `mcp.tools` need the negotiated `mcp` capability; `mcp.connect` (spawns a process) and `mcp.call` (hands the request to that process) additionally require a grant (cap `mcp`, high risk, targets `mcp:<server>` and `mcp:<server>/<tool>` — the call ARGUMENTS never ride the target). The client serves NO server-initiated surface beyond `ping` (answered with an empty result); everything else answers METHOD_NOT_FOUND — a server cannot pull sampling/roots capabilities Vexel never granted. `mcp.connect` / `mcp.call` are audited (M75 chain, targets per above).
5. **Supervision is bounded backoff with an honest ceiling.** A crashed ready session re-enters `initializing`, re-spawns and re-runs the full handshake after the core backoff delay (base 1 s, capped 60 s, default ceiling 5 restarts); at the ceiling the session CLOSES with a plain-language `lastError` — never an undead retry loop. A user-disconnected session stays closed (a zombie never resurrects).

## Consequences

- M98 (MCP tools as user-invoked context) and M99 (Vexel as an MCP server) build on the same grammar and catalog risk labels without a new protocol layer; the per-call grant flow is already the M74 UX the extension renders.
- Protocol churn is answered by extending `MCP_SUPPORTED_VERSIONS` deliberately (the fail-closed negotiation table) — a new server dialect is a one-line, reviewed change, not silent drift.
- The tool catalog data (schemas + risk labels) rides `mcp.tools`; the extension catalog card renders it (the UI surface lands with M98's user-invoked flows, which need the same rows).

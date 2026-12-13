# ADR 0088 — M99 Vexel as an MCP server: stdio-first, the read-only floor, and dispatch through the real service host

* Status: accepted (M99)
* Date: recorded at implementation

## Context

M99 (milestones/M99.md) exposes "workspace search, context packing, git context and checkpoints as an MCP server" so external clients (desktop assistants, IDE agents) can use Vexel's safe, indexed context. Acceptance criteria: "Clients cannot bypass workspace policy.", "Read-only default verified.", "Latency overhead < 20 ms." The M97 client already owns the JSON-RPC 2.0 grammar and risk labels in core; the companion service host already owns every policy check (M16 confinement, M70 trust, M74 grants, M75 audit).

## Decision

1. **The server reuses the ONE wire grammar; the transports stay thin.** `core/mcp-server.ts` owns the server envelopes (initialize/tools/list/tools/call/ping), the fixed tool catalog and the dispatch decision table; the frame parser is the M97 `parseServerMessage` — one grammar for both directions. `companion/mcp-server-host.ts` is the newline-delimited stdio loop (the transport Claude Desktop / Cursor-class clients spawn), off by default: it exists only while `vexel-companion mcp-server` runs.
2. **Every dispatch goes through the REAL service host.** The host never touches the filesystem or git itself: each tool maps to an existing companion wire method (`search.code`, `fs.read`, `fs.pack`, `git.diff`, `checkpoint.list` — the write opt-in adds `fs.write`), and the call rides `ServiceHost.dispatch` with the client's negotiated caps. "Clients cannot bypass workspace policy" is inherited, not reimplemented; the host additionally records one audit row per call with actor `mcp:<client>` so an external client is never misattributed to `extension`.
3. **The read-only floor is structural.** The catalog is the five read-only tools by default; `allowWrites` in the client config only ADDS the write tool, and even then the dispatch still rides `fs.write` — whose M74 grant gate prompts per call. A config flag can never grant what the policy store refuses, and `authorizedCatalog` can only subtract tools, never add ones that do not exist.
4. **Per-client authorization and rate limits ride a fail-closed document.** `vexel.mcp-clients/v1` (stateDir/mcp-clients.json): kebab client names, transport, keychain-REF tokens (a literal `token` field is a violation — no secret sits in a config file, the M97 rule), bounded rates (1-600 rpm). The token bucket is pure with an injectable clock; a refused call answers a JSON-RPC error naming the retry window.
5. **The < 20 ms overhead budget pins the pure layer.** The per-call server overhead (frame parse + decision + rate check + envelope) is measured in micro-milliseconds (`core/bench/mcp-server.bench.ts`); the budget's headroom belongs to the services doing real work.

## Consequences

- Popular clients connect through a standard stdio config (`command: vexel-companion, args: [mcp-server]` — documented in `docs/companion/mcp-server.md` with per-client config examples); no new protocol layer, no new dependency.
- The M98 runner and the M99 server are two faces of the same catalog conventions; a tool added to the server catalog is a reviewed change to one table.
- HTTP-loopback transports stay a documented future step (the client schema reserves `http-loopback`); the stdio path needs no listener and no port.

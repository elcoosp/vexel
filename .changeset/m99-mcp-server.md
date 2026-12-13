---
'@vexel/companion': minor
'@vexel/core': minor
---

M99 — Vexel as an MCP server. The core gains the server half of the M97
wire grammar: the fixed read-only tool catalog (search, read_file,
pack_context, git_diff, list_checkpoints — each mapped to its
policy-enforcing companion wire method), the opt-in write tool (its
dispatch still rides fs.write, so the M74 grant gate prompts per call),
the fail-closed `vexel.mcp-clients/v1` clients document (kebab names,
keychain-REF tokens only — a literal token is a violation; bounded rates),
the per-client token-bucket rate limiter with an injectable clock, and the
full server step (initialize / tools/list / tools/call / ping /
METHOD_NOT_FOUND) over an injected dispatch seam. The companion gains the
stdio server host (`vexel-companion mcp-server`): newline-delimited
JSON-RPC 2.0 in/out, every tools/call dispatched through the REAL
ServiceHost.dispatch — M16 workspace confinement, the M70 trust gate, the
M74 grants and the M75 audit chain are inherited, never reimplemented —
plus one `mcp:<client>` audit row per call. Read-only by default and off
by default (the process IS the server). Bench: the pure server overhead is
micro-milliseconds p95 (the M99 budget is < 20 ms per call).

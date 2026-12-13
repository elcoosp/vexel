# ADR 0087 — M98 MCP tools as user-invoked context: pure planners, the provenance header format, and the bounded caller-driven retry

* Status: accepted (M98)
* Date: recorded at implementation

## Context

M98 (milestones/M98.md) lets users "invoke MCP tools/resources from the palette and insert the results into the composer after review; no background autonomous tool loops". The acceptance criteria: "Every invocation is user-initiated.", "Results pass secret scan before insert.", "Provenance recorded in the attachment header." The M97 client surface (mcp.status / mcp.tools / mcp.call behind the `mcp` capability and the M74 grant gate) already exists; the M97 ADR deferred the extension catalog card to "M98's user-invoked flows". Tool output is the least trusted text in the product — the milestone names prompt injection as the risk.

## Decision

1. **The planners are pure core; the surface is a thin DOM shell.** `core/mcp-invocation.ts` owns the `@mcp:<server>/<tool>` reference grammar (fail-closed, kebab ids only), the JSON-Schema → argument-form planner (bounded at 16 fields / 32 enum options; unsupported types render as an editable validated `json` field, never a guess), the result-preview plan, the provenance composers, the shortcuts ledger and the failure/retry taxonomy. `extension/src/features/mcp-run.ts` shapes the M97 wire answers into renderable rows and outcomes (the M74/M76 prompt-model pattern); `mcp-run-surface.ts` renders them. The `McpPort` seam exposes EXACTLY three calls (status/tools/call) — there is no subscription, scheduler or polling seam an autonomous loop could ride, and the retry plan carries a delay the caller must press to consume. This is the structural form of "Every invocation is user-initiated."
2. **The secret gate is the M18 single decision with `redact` as the default.** Every other outbound path defaults to `warn` (M18); tool results default to `redact` because untrusted server output must never be able to smuggle a secret into the composer through a rushed review. `block` returns EMPTY content — the M18 structural guarantee. Truncation happens AFTER the secret gate, so a redaction never pushes content past the ceiling unseen; the marker counts into the ceiling. The preview (size, token estimate, findings, action banner) renders before anything is inserted, and a blocked result renders no insert buttons at all.
3. **The provenance header is a fixed-format line that tool output cannot forge.** Format: `### MCP tool result: <server>/<tool> · <ISO> · <duration> ms · user-invoked` (plus ` · truncated` when cut). Server/tool names are flattened (newlines removed) so a hostile tool name cannot manufacture additional header lines, and the payload rides a fence below the header (core `fence`). The same header fronts the inline and the attachment composers; the attachment label is `mcp-<server>-<tool>.md` with non-kebab characters collapsed.
4. **Shortcuts are a bounded, metadata-only ledger.** `vexel.mcp-invocations/v1` (extension storage key `vexel:mcp-invocations:v1`, local area, plain envelope — the M91 precedent for non-content ledgers): kebab server/tool ids, counts, timestamps. Cap 24 entries with coldest-eviction; the fail-closed parse degrades a corrupted document to empty. No tool output, no arguments, no results ever enter the ledger — the privacy inventory documents it as metadata.
5. **Failures classify honestly and retries stay bounded.** Grant/policy denials (E_GRANT, E_DENIED, E_CAPABILITY, E_TRUST, E_LOCKED) and protocol misuse are FINAL — retrying would nag a prompt the user just answered. Transport and timeout failures may retry on a deterministic ladder (500 ms → 1 s → 2 s, then exhausted); the surface renders one Retry button per failure and schedules the single planned attempt on that press.

## Consequences

- The palette gains an "MCP" header pill and the save drawer a "Tools" button; both mount the same runner (the M76 command-picker pattern), and every insert routes through the single M34 Inserter or the draft seam.
- The `@mcp:` typed reference pre-fills the runner selection (server/tool segments), so the palette trigger and the panel agree on one grammar.
- M99 (Vexel as an MCP server) can reuse the same catalog risk labels and the result-shape conventions from the client side; the provenance header format is now the shared contract for "this payload came from a user-invoked tool".
- Protocol/UX drift is a reviewed change to one planner table, not silent behavior in three surfaces.

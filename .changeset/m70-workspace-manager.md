---
'@vexel/companion': minor
'@vexel/protocol': minor
'@vexel/core': minor
---

M70 — Workspace manager: multi-root, policies, file watching.
`@vexel/core/src/workspace-trust.ts`: the fail-closed trust ledger
envelope (parse/serialize round trip, default-deny decision table —
"Untrusted workspaces cannot run commands or write until trusted";
reads never gated). `@vexel/core/src/workspace-config.ts`: the
`.vexel/config.toml` schema (deny globs, commands_allow, formatter,
size caps, readonly) with deny-wins merge over the M16 policy.toml
layer and the same fail-closed parser discipline. `@vexel/companion`:
the persisted trust store (`trust.json`, 0600, corrupted-ledger answers
default-deny), the cross-platform watcher (native recursive fs.watch
with a bounded polling-resync fallback, 25 ms debounce, ignore
integration over the shared deny globs + `.vexel/**`, queue capped at
4096 with the overflow flag), the inotify limits detection and
guidance, the `workspace.{list,trust,policy,watch}` wire methods behind
the new `workspace` capability, and the `fs.write` `E_TRUST` gate.
`@vexel/protocol`: the host→client `event` envelope and the protocol
minor bump to 1.1 — events flow only to sessions that negotiated
minor ≥ 1 and the `workspace` capability, so a v1.0 session never
receives an envelope it cannot validate. Bench: event delivery p95
27.09 ms vs the 300 ms acceptance ceiling, 1000-file burst with 0
drops. Measured numbers and budgets in docs/companion-protocol.md §10.

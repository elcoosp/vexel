---
'@vexel/core': minor
'@vexel/companion': minor
'@vexel/protocol': minor
'@vexel/extension': minor
---

M69 (ROADMAP §P3): the companion auto-update channel and the protocol compatibility negotiation floor. `@vexel/core` grows `update-plan.ts`: the signed v1 update manifest (canonical bytes, Ed25519 over an injected verify port, fail-closed parse), the enterprise opt-out/pin/channel policy, the two-stage install decision (download → signature + digest + size verify → swap), the automatic rollback table (a failed health check restores the previous binary and quarantines the failed version) and `describeVersionMismatch` (every handshake mismatch answers the concrete versions, the side to move and the exact command — never a generic error). `@vexel/protocol` adds the optional `minExtension` floor to the `ready` frame and surfaces it on the Negotiation. `@vexel/companion` wires `createCompanionUpdater` (staging, atomic rename swap with a `.previous` backup, restart handoff, health check, automatic rollback, 0600 state file with the quarantine memory), the `update.{status,check,apply}` wire methods (status public; check/apply on `exec`; apply requires `confirm`) and the daemon's bounded self-update schedule (immediate first check, 30 min → 24 h backoff). The extension's doctor grows the `companion.version` check that renders the specific fix (`update-companion` copies `vexel-companion update`, `update-extension` points at the store).

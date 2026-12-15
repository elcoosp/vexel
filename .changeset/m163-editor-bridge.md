---
'@vexel/companion': minor
'@vexel/core': minor
'@vexel/protocol': minor
---

M163 — VS Code extension: send selection and diagnostics, apply from
browser. Core gains the editor-bridge engine (`editor-bridge.ts`): the
four attach commands (selection/file/diagnostics/diff) with the
fail-closed per-command grammar (ordered 0-based editor ranges, the
severity vocabulary, the safe-ref diff grammar), payload composition
over the M1 fence + the M42 token estimate, the thin-client wire plan
onto the EXISTING M146 methods (automation.attach / automation.insert —
one executor, no send path), the apply round trip (fingerprinted
requests over the canonical bytes, `confirmIdeApply` with the
ACK_REQUIRED / ID_MISMATCH / FINGERPRINT_MISMATCH / ACK_EXPIRED
refusals and the editor.autoApply setting as the only honest bypass),
the M16 workspace-sync plan and the telemetry-free diagnostics grammar
(identity-shaped fields refused by name). The companion gains the `ide`
capability (protocol COMPANION_CAPABILITIES) and the editor service:
`ide.attach`, `ide.apply.{create,pending,claim,confirm,resolve}`,
`ide.workspaces` — the apply ledger with the TTL sweep and the
daemon-side trust rows; `ide.attach` / `ide.apply.confirm` /
`ide.apply.resolve` join AUDITED_METHODS (`ide-attach:<kind>` /
`ide-apply:<id>` targets), docs/companion/security-model.md regenerated
from the renderer. Docs: docs/editor-integrations.md,
docs/adr/0115-editor-integrations.md. Bench: selection parse 0.0088 ms
p95, payload compose 0.0874 ms p95, 16-file apply plan 0.0350 ms p95.

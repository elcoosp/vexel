---
'@vexel/core': minor
'@vexel/companion': minor
'@vexel/extension': minor
'@vexel/protocol': minor
---

M146 — Public API and CLI automation: the pure decision tables in
`packages/core/src/public-api.ts`, the daemon automation service in
`packages/companion/src/services/automation.ts`, the CLI verbs in
`packages/companion/src/automation-cli.ts` + `bin.ts`, and the
extension-side gate/executor in
`packages/extension/src/background/{external-api,automation-executor}.ts`.
The automation method vocabulary is exactly `automation.{open,attach,
insert}` — there is no send method structurally, and the send guardrail
refuses every send-shaped name with the named `send-refused` reason
BEFORE the generic unknown-method answer ("Scripts cannot trigger
sending."; the M96 page-side gate stays the only send path). The CLI
verbs (`vexel attach|insert|open|pack` + `vexel callers
authorize|revoke|list`) are planned by `planAutomationCli` (pure;
`pack` is the two-step fs.pack → automation.attach plan) and executed
over the daemon socket with the M65 client session; the daemon's
automation service validates, rate-limits (the per-caller sliding
window) and queues the request; the extension executor polls
(`automation.pending` → `automation.claim` — the M65 protocol carries
client→host requests only, so the host never pushes), executes in the
AI Mode page and reports through `automation.result`, settling the
CLI's promise; an unclaimed request answers the honest E_TIMEOUT, never
a fake success. External messaging (`chrome.runtime.onMessageExternal`)
re-checks the companion-owned caller allowlist + consent records
(the 0600 `automation-callers.json` store — the M74 discipline) through
`planExternalCaller` — "Unknown callers are rejected." — prompts
unconsented callers with the consent copy (the operator authorizes via
`vexel callers authorize <extension-id>`), and submits through the same
audited daemon queue. `automation.{open,attach,insert,authorize}` join
`AUDITED_METHODS` with the session/thread, attachment-count, composer
and caller targets (the inserted TEXT never rides the audit target).
The `automation` capability joins `COMPANION_CAPABILITIES` (the
negotiation gates the surface — sessions that never request it never
see the methods); the manifest gains `externally_connectable.ids`
(the build-time fence the runtime gate narrows). Acceptance criteria
pinned by `packages/core/test/public-api.test.ts` (21 tests),
`packages/companion/test/automation.unit.test.ts` (8 tests over a LIVE
daemon socket — "CLI covers documented flows E2E.") and
`packages/extension/test/unit/external-api.test.ts` (11 tests — caller
spoofing, no-send, rate limits); shapes pinned by
`packages/companion/bench/automation.bench.ts` (CLI plan 9 µs, guardrail
0.4 µs, limiter 45 µs, service round trip 21 µs p95); walkthrough in
`examples/public-api.mts`; ADR 0109.
